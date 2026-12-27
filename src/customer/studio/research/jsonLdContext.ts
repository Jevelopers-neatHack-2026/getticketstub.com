type Json = Record<string, unknown>;
type Term = { iri?: string; scope?: unknown; prefix: boolean };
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
    }
    terms.set(key, { iri, scope: definition?.["@context"], prefix: definition?.["@prefix"] !== false });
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

type Property = { key: string; iri: string; value: unknown; context: JsonLdContext };
export type JsonLdNode = { node: Json; types: string[]; properties: Property[]; valid: boolean };

export function isUrlProperty({ iri }: Property): boolean {
  return iri === "url" || /^https?:\/\/schema\.org\/url$/.test(iri);
}

export function resolveIdentity(value: unknown, context: JsonLdContext): URL | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  try {
    const raw = value.trim();
    return new URL(raw.includes(":") ? expandTerm(raw, context) : raw, context.base);
  } catch {
    return undefined;
  }
}

// @nest groups properties of this node, even when the grouping term has its own scope.
export function readJsonLdNode(node: Json, active: JsonLdContext): JsonLdNode {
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
      const scope = context.terms.get(key)?.scope;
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
      properties.push({ key, iri, value, context: scoped });
    }
  }
  // Type scopes apply to this node's values, references and @nest groups.
  // Only a new node object reverts to the context before the type scope.
  if (active.child) {
    const keys = Object.keys(node).map((key) => expandTerm(key, active));
    if (!keys.includes("@value") && !(keys.length === 1 && keys[0] === "@id")) active = active.child;
  }
  addGroup(node, active);
  return { node, types, properties, valid };
}

// Keep invalid or empty values visible to providers that require every URL to match.
export function* urlValues(value: unknown, context: JsonLdContext): Generator<URL | JsonLdNode | undefined> {
  if (Array.isArray(value)) {
    if (!value.length) yield undefined;
    for (const item of value) yield* urlValues(item, context);
  } else if (value && typeof value === "object") {
    const reference = readJsonLdNode(value as Json, context);
    const sets = reference.properties.filter(({ iri }) => iri === "@set");
    if (!sets.length) yield reference;
    else if (!reference.valid || sets.length !== 1 || reference.properties.some(({ iri }) => iri !== "@set" && iri !== "@index")) {
      yield undefined;
    } else {
      yield* urlValues(sets[0].value, sets[0].context);
    }
  } else {
    yield resolveIdentity(value, context);
  }
}
