type Json = Record<string, unknown>;
type Term = { iri?: string; scope?: unknown; prefix: boolean; type?: string; idMap?: boolean; indexMap?: boolean; typeMap?: boolean };
export type JsonLdContext = { terms: Map<string, Term>; base: string | undefined; documentBase?: string; vocab?: string; child?: JsonLdContext };

function expandTerm(key: string, { terms, vocab = "" }: JsonLdContext): string {
  const colon = key.indexOf(":");
  if (key.startsWith("@") || key.includes("://")) return key;
  if (colon < 0) return terms.get(key)?.iri ?? vocab + key;
  const prefix = terms.get(key.slice(0, colon));
  return prefix?.iri && prefix.prefix ? prefix.iri + key.slice(colon + 1) : key;
}

// Interpret local terms and the standard schema.org vocabulary offline. Never fetch a remote context to resolve a base.
function applyContext(active: JsonLdContext, value: unknown, propagate = true): JsonLdContext {
  if (value === undefined) return active;
  if (Array.isArray(value)) return value.reduce<JsonLdContext>((ctx, item) => applyContext(ctx, item, propagate), active);
  const explicit = value && typeof value === "object" ? (value as Json)["@propagate"] : undefined;
  const scoped = defineTerms(active, value);
  const inherit = typeof explicit === "boolean" ? explicit : propagate;
  if (!inherit) return { ...scoped, child: active.child ?? active };
  // A propagating definition also updates the context restored for descendants.
  return active.child ? { ...scoped, child: defineTerms(active.child, value) } : scoped;
}

function defineTerms(active: JsonLdContext, value: unknown): JsonLdContext {
  if (value === null) return { terms: new Map(), base: active.documentBase, documentBase: active.documentBase };
  if (typeof value === "string") {
    if (!/^https?:\/\/schema\.org\/?$/i.test(value)) return { ...active, base: undefined };
    const terms = new Map(active.terms);
    terms.set("schema", { iri: "https://schema.org/", prefix: true });
    terms.set("id", { iri: "@id", prefix: false });
    terms.set("type", { iri: "@type", prefix: false });
    return { ...active, terms, vocab: "https://schema.org/" };
  }
  if (!value || typeof value !== "object") return active;
  const context = value as Json;
  const terms = new Map(active.terms);
  const rawVocab = context["@vocab"];
  let vocab = rawVocab === null ? undefined : active.vocab;
  // Define dependencies first so compact IRIs can precede their prefix declaration.
  const pending = new Set(Object.keys(context).filter((key) => !key.startsWith("@")));
  function define(key: string) {
    if (!pending.delete(key)) return;
    const raw = context[key];
    const definition = raw && typeof raw === "object" ? raw as Json : undefined;
    const id = definition ? definition["@id"] : raw;
    let iri: string | undefined;
    if (typeof id === "string") {
      define(id.split(":")[0]);
      iri = expandTerm(id, { ...active, terms, vocab });
    } else if (id === null) {
      iri = "";
    } else if (definition) {
      iri = (vocab ?? "") + key;
    }
    const type = definition?.["@type"];
    const container = definition?.["@container"];
    terms.set(key, {
      iri, scope: definition?.["@context"], prefix: definition?.["@prefix"] !== false,
      type: typeof type === "string" ? type : undefined,
      idMap: container === "@id" || (Array.isArray(container) && container.includes("@id")),
      indexMap: container === "@index" || (Array.isArray(container) && container.includes("@index")),
      typeMap: container === "@type" || (Array.isArray(container) && container.includes("@type")),
    });
  }
  if (typeof rawVocab === "string") {
    if (rawVocab.includes(":")) define(rawVocab.split(":")[0]);
    vocab = expandTerm(rawVocab, { ...active, terms });
  }
  pending.forEach(define);
  let base = Object.hasOwn(context, "@import") ? undefined : active.base;
  if (Object.hasOwn(context, "@base")) {
    const raw = context["@base"];
    try {
      base = typeof raw === "string" ? new URL(raw, base).href : undefined;
    } catch {
      base = undefined;
    }
  }
  return { terms, base, vocab, documentBase: active.documentBase };
}

export type JsonLdValue = { value: unknown; context: JsonLdContext; mapId?: string; mapType?: string };
type Property = JsonLdValue & { key: string; iri: string; type?: string };
export type JsonLdNode = { source: Json; node: Json; types: string[]; properties: Property[]; valid: boolean };

export function isUrlProperty({ iri }: Property): boolean {
  return iri === "url" || /^https?:\/\/schema\.org\/url$/.test(iri);
}

export function resolveIdentity(value: unknown, context: JsonLdContext, type?: string): URL | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  try {
    const raw = value.trim();
    const iri = type === "@vocab" || raw.includes(":") ? expandTerm(raw, context) : raw;
    return iri ? new URL(iri, context.base) : undefined;
  } catch {
    return undefined;
  }
}

// @nest groups properties of this node, even when the grouping term has its own scope.
export function readJsonLdNode(node: Json, active: JsonLdContext, mapId?: string): JsonLdNode {
  const source = node;
  const mapContext = active;
  const properties: Property[] = [];
  const types: string[] = [];
  let valid = true;
  function addGroup(group: Json, inherited: JsonLdContext) {
    const local = applyContext(inherited, group["@context"]);
    let context = local;
    const scopedTypes: string[] = [];
    for (const [key, value] of Object.entries(group)) {
      if (expandTerm(key, local) !== "@type") continue;
      for (const type of Array.isArray(value) ? value : [value]) {
        if (typeof type !== "string") continue;
        types.push(expandTerm(type, local));
        scopedTypes.push(type);
      }
    }
    for (const type of scopedTypes.sort()) context = applyContext(context, local.terms.get(type)?.scope, false);
    for (const [key, value] of Object.entries(group)) {
      if (key === "@context") continue;
      const iri = expandTerm(key, context);
      const term = context.terms.get(key);
      const scope = term?.scope;
      if (iri === "@nest") {
        const scoped = applyContext(context, scope);
        for (const nested of Array.isArray(value) ? value : [value]) {
          if (!nested || typeof nested !== "object" || Array.isArray(nested)) valid = false;
          else addGroup(nested as Json, scoped);
        }
        continue;
      }
      let scoped = context;
      if (scope !== undefined) {
        // A property scope starts on the value itself, after leaving any parent type scope.
        const child = applyContext(context.child ?? context, scope);
        scoped = context.child || child.child ? { ...applyContext(context, scope), child } : child;
      }
      const property = { key, iri, value, context: scoped, type: term?.type };
      if ((term?.idMap || term?.indexMap || term?.typeMap) && value && typeof value === "object" && !Array.isArray(value)) {
        const entries = Object.entries(value);
        if (!entries.length) properties.push(property);
        for (const [index, items] of entries) {
          const key = expandTerm(index, scoped) === "@none" ? undefined : index;
          properties.push({ ...property, value: items, mapId: term.idMap ? key : undefined, mapType: term.typeMap && key ? expandTerm(key, scoped) : undefined });
        }
      } else properties.push(property);
    }
  }
  // Type scopes apply to this node's values, references and @nest groups.
  // Only a new node object reverts to the context before the type scope.
  if (active.child) {
    const keys = Object.keys(node).map((key) => expandTerm(key, active));
    if (!keys.includes("@value") && !(keys.length === 1 && keys[0] === "@id")) active = active.child;
  }
  addGroup(node, active);
  // The map supplies a missing ID in the map's context, before any local overrides.
  // Keep the original object so discovery and validation identify the same node.
  if (mapId !== undefined && !properties.some(({ iri }) => iri === "@id")) {
    properties.push({ key: "@id", iri: "@id", value: mapId, context: mapContext });
    node = { ...source, "@id": resolveIdentity(mapId, mapContext)?.href ?? mapId };
  }
  return { source, node, types, properties, valid };
}

export function* jsonLdNodes({ value, context, mapId, mapType }: JsonLdValue): Generator<JsonLdNode> {
  if (Array.isArray(value)) {
    for (const item of value) yield* jsonLdNodes({ value: item, context, mapId, mapType });
  } else if (value && typeof value === "object") {
    const node = readJsonLdNode(value as Json, context, mapId);
    if (mapType) node.types.push(mapType);
    yield node;
  }
}

// Keep invalid or empty values visible to providers that require every URL to match.
export function* urlValues({ value, context, mapId, type }: JsonLdValue & { type?: string }): Generator<URL | JsonLdNode | undefined> {
  if (Array.isArray(value)) {
    if (!value.length) yield undefined;
    for (const item of value) yield* urlValues({ value: item, context, mapId, type });
  } else if (value && typeof value === "object") {
    const reference = readJsonLdNode(value as Json, context, mapId);
    const wrappers = reference.properties.filter(({ iri }) => iri === "@set" || iri === "@list");
    if (!wrappers.length) yield reference;
    else if (!reference.valid || wrappers.length !== 1 || reference.properties.some((property) => property !== wrappers[0] && property.iri !== "@index")) {
      yield undefined;
    } else {
      yield* urlValues({ ...wrappers[0], type });
    }
  } else {
    yield resolveIdentity(value, context, type);
  }
}

// Keep unresolved declarations visible so a matching alias cannot hide a bad value.
export function* declaredIdentities(node: JsonLdNode): Generator<["@id" | "url", URL | undefined]> {
  if (!node.valid) yield ["@id", undefined];
  for (const property of node.properties) {
    if (property.iri === "@id") {
      yield ["@id", resolveIdentity(property.value, property.context)];
    } else if (isUrlProperty(property)) {
      for (const item of urlValues(property)) {
        if (!item || item instanceof URL) yield ["url", item];
        else if (!item.properties.some(({ iri }) => iri === "@id")) yield ["url", undefined];
        else for (const [, url] of declaredIdentities(item)) yield ["url", url];
      }
    }
  }
}
