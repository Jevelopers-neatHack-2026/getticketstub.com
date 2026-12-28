// Offline route inventory and route-state matrix verification (GT-01 / #7).
// Checks that every Next.js page and API route in src/app is documented in docs/architecture/routes.md,
// that /stub-lab and other recent routes are covered in the route-state matrix, that NAV_FREE aligns with
// the doc, and that key boundary files (not-found, error, global-error, /map, /stub-lab, /payment/return)
// implement their documented states and recovery links.
// Run: node scripts/check-routes.mjs
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const PAGE_FILE = /^page\.(ts|tsx|js|jsx|mjs)$/;
const ROUTE_FILE = /^route\.(ts|tsx|js|jsx|mjs)$/;
const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const MATRIX_COLUMNS = [
  "Route",
  "loading",
  "empty",
  "success",
  "partial",
  "unsupported",
  "unauthorized",
  "cancelled",
  "failure",
  "Recovery",
];

function normalizeAppPath(relDir) {
  const segs = relDir
    .split(sep)
    .filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith("_"));
  return segs.length === 0 ? "/" : `/${segs.join("/")}`;
}

function splitMarkdownRow(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return null;
  const inner = trimmed.slice(1, -1);
  return inner.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, "|").trim());
}

function parseTableAfterHeading(lines, heading) {
  const start = lines.findIndex((line) => line.trim() === heading);
  assert.ok(start !== -1, `Missing section "${heading}" in docs/architecture/routes.md`);

  let i = start + 1;
  while (i < lines.length) {
    const t = lines[i].trim();
    if (i > start && /^#{1,6}\s/.test(t)) break;
    if (t.startsWith("|") && i + 1 < lines.length && /^\|\s*[-:]+(?:\s*\|\s*[-:]+)+\s*\|?$/.test(lines[i + 1].trim())) {
      const headers = splitMarkdownRow(lines[i]);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        const cells = splitMarkdownRow(lines[i]);
        if (cells) {
          const row = {};
          headers.forEach((h, idx) => {
            row[h] = cells[idx] ?? "";
          });
          rows.push(row);
        }
        i++;
      }
      return { headers, rows };
    }
    i++;
  }
  throw new Error(`Missing markdown table under "${heading}" in docs/architecture/routes.md`);
}

function extractBacktickedPaths(cell) {
  return [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
}

function extractExportedMethods(filePath) {
  const source = readFileSync(filePath, "utf8");
  const methods = new Set();
  for (const method of HTTP_METHODS) {
    const re = new RegExp(`\\bexport\\s+(?:const|async\\s+function|function)\\s+${method}\\b`);
    if (re.test(source)) methods.add(method);
  }
  return [...methods].sort();
}

/** Discovers all page.* and API route.* files under src/app. */
export function listAppRoutes(root = DEFAULT_ROOT) {
  const appDir = join(root, "src/app");
  const pages = [];
  const apis = [];

  (function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      const relDir = relative(appDir, dir);
      const urlPath = normalizeAppPath(relDir);
      if (PAGE_FILE.test(entry.name)) {
        pages.push({ path: urlPath, file: relative(root, full).split(sep).join("/") });
      } else if (ROUTE_FILE.test(entry.name)) {
        apis.push({
          path: urlPath,
          file: relative(root, full).split(sep).join("/"),
          methods: extractExportedMethods(full),
        });
      }
    }
  })(appDir);

  pages.sort((a, b) => a.path.localeCompare(b.path));
  apis.sort((a, b) => a.path.localeCompare(b.path));
  return { pages, apis };
}

/** Parses pages, redirects, API routes, and the route-state matrix from docs/architecture/routes.md. */
export function parseRoutesDoc(markdown) {
  const lines = markdown.split(/\r?\n/);
  const pagesTable = parseTableAfterHeading(lines, "## Pages");
  const redirectsTable = parseTableAfterHeading(lines, "### Redirects");
  const apiTable = parseTableAfterHeading(lines, "## API routes");
  const matrixTable = parseTableAfterHeading(lines, "## Route-state matrix");

  const docPages = [];
  for (const row of pagesTable.rows) {
    for (const p of extractBacktickedPaths(row.Route ?? "")) {
      if (p.startsWith("/")) docPages.push({ path: p, row });
    }
  }

  const docRedirects = [];
  for (const row of redirectsTable.rows) {
    const froms = extractBacktickedPaths(row.From ?? "").filter((p) => p.startsWith("/") && !p.startsWith("/api/"));
    for (const p of froms) docRedirects.push({ path: p, row });
  }

  const docApis = new Map();
  for (const row of apiTable.rows) {
    const paths = extractBacktickedPaths(row.Route ?? "").filter((p) => p.startsWith("/api/"));
    const methodText = row.Methods ?? "";
    const rowMethods = new Set(HTTP_METHODS.filter((m) => new RegExp(`\\b${m}\\b`).test(methodText)));
    const perPath = methodText.split(",").map((part) => new Set(HTTP_METHODS.filter((m) => new RegExp(`\\b${m}\\b`).test(part))));
    paths.forEach((p, idx) => {
      const methods = perPath.length === paths.length ? [...perPath[idx]].sort() : [...rowMethods].sort();
      docApis.set(p, { path: p, methods, row });
    });
  }

  return { pagesTable, redirectsTable, apiTable, matrixTable, docPages, docRedirects, docApis };
}

function appPageMatchesDoc(appPath, docPageSet) {
  if (appPath === "/admin/[[...path]]") return docPageSet.has("/admin") && docPageSet.has("/admin/[...path]");
  return docPageSet.has(appPath);
}

function docPageMatchesApp(docPath, appPageSet) {
  if (docPath === "/_not-found") return true;
  if (docPath === "/admin" || docPath === "/admin/[...path]") return appPageSet.has("/admin/[[...path]]");
  return appPageSet.has(docPath);
}

/** Verifies docs/architecture/routes.md matches every page and API route in src/app without shadowing. */
export function checkRouteInventory(root = DEFAULT_ROOT) {
  const { pages, apis } = listAppRoutes(root);
  const docText = readFileSync(join(root, "docs/architecture/routes.md"), "utf8");
  const doc = parseRoutesDoc(docText);

  assert.equal(new Set(pages.map((p) => p.path)).size, pages.length, "Duplicate page routes discovered under src/app");
  assert.equal(new Set(apis.map((a) => a.path)).size, apis.length, "Duplicate API routes discovered under src/app/api");
  for (const boundaryFile of ["src/app/not-found.tsx", "src/app/error.tsx", "src/app/global-error.tsx"]) {
    assert.ok(existsSync(join(root, boundaryFile)), `Missing required error boundary file ${boundaryFile}`);
  }

  const appPageSet = new Set(pages.map((p) => p.path));
  const docPageSet = new Set([...doc.docPages.map((p) => p.path), ...doc.docRedirects.map((p) => p.path)]);

  for (const page of pages) {
    assert.ok(
      appPageMatchesDoc(page.path, docPageSet),
      `Page ${page.path} (${page.file}) is not documented in docs/architecture/routes.md`,
    );
  }
  for (const docPage of doc.docPages) {
    assert.ok(
      docPageMatchesApp(docPage.path, appPageSet),
      `Documented page ${docPage.path} has no matching page file in src/app`,
    );
  }

  const appApiMap = new Map(apis.map((a) => [a.path, a]));
  for (const api of apis) {
    const documented = doc.docApis.get(api.path);
    assert.ok(documented, `API route ${api.path} (${api.file}) is not documented in docs/architecture/routes.md`);
    assert.ok(api.methods.length > 0, `API route ${api.path} exports no standard HTTP method`);
    for (const m of api.methods) {
      assert.ok(
        documented.methods.includes(m),
        `API route ${api.path} exports ${m} in ${api.file}, but docs/architecture/routes.md lists [${documented.methods.join(", ")}]`,
      );
    }
  }
  for (const [docApiPath, entry] of doc.docApis) {
    const actual = appApiMap.get(docApiPath);
    assert.ok(actual, `Documented API route ${docApiPath} does not exist in src/app/api`);
    for (const m of entry.methods) {
      assert.ok(
        actual.methods.includes(m),
        `docs/architecture/routes.md lists ${m} on ${docApiPath}, which is not exported by ${actual.file}`,
      );
    }
  }

  const stubLabRow = doc.docPages.find((p) => p.path === "/stub-lab")?.row;
  assert.ok(stubLabRow, "/stub-lab must appear in the Pages table of docs/architecture/routes.md");
  assert.match(stubLabRow.Notes, /noindex/i, "/stub-lab row must note noindex");
  assert.match(stubLabRow.Notes, /NAV_FREE/, "/stub-lab row must note NAV_FREE");
  assert.match(stubLabRow["Demo vs live"], /synthetic/i, "/stub-lab row must note synthetic sample data only");

  return { pageCount: pages.length, apiCount: apis.length };
}

/** Verifies NAV_FREE and navigation routes match docs/architecture/routes.md. */
export function checkNavigationAlignment(root = DEFAULT_ROOT) {
  const routesSource = readFileSync(join(root, "src/customer/nav/routes.ts"), "utf8");
  const navFreeMatch = routesSource.match(/export const NAV_FREE = \[([^\]]+)\]/);
  assert.ok(navFreeMatch, "Could not find NAV_FREE in src/customer/nav/routes.ts");
  const navFree = [...navFreeMatch[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(navFree, ["/", "/parts", "/stub-lab"], "NAV_FREE should hold /, /parts, /stub-lab");

  const docText = readFileSync(join(root, "docs/architecture/routes.md"), "utf8");
  for (const route of navFree) {
    assert.ok(docText.includes(`\`${route}\``), `docs/architecture/routes.md must mention NAV_FREE route ${route}`);
  }
  assert.match(
    docText,
    /`\/`, `\/parts` and `\/stub-lab` are the only routes without the sidebar \(`NAV_FREE`/,
    "docs/architecture/routes.md must list /, /parts and /stub-lab as NAV_FREE",
  );
  return { navFree };
}

/** Verifies every documented page is covered by a valid row in the Route-state matrix. */
export function checkRouteMatrix(root = DEFAULT_ROOT) {
  const docText = readFileSync(join(root, "docs/architecture/routes.md"), "utf8");
  const { docPages, matrixTable } = parseRoutesDoc(docText);

  assert.deepEqual(matrixTable.headers, MATRIX_COLUMNS, "Route-state matrix columns must match expected schema");

  const coveredRoutes = new Set();
  for (const row of matrixTable.rows) {
    const label = row.Route ?? "";
    const rowRoutes = extractBacktickedPaths(label).filter((p) => p.startsWith("/"));
    for (const r of rowRoutes) coveredRoutes.add(r);
    if (/unknown path/i.test(label)) coveredRoutes.add("/_not-found");

    assert.ok(row.Recovery.length > 0, `Route-state matrix row "${label}" must specify a Recovery path`);
    const hasOutcome = row.success.length > 0 || row.failure.length > 0;
    assert.ok(hasOutcome, `Route-state matrix row "${label}" must document success or failure state`);
  }

  for (const { path } of docPages) {
    if (path === "/admin" || path === "/admin/[...path]") {
      assert.ok(coveredRoutes.has("/admin/**"), "Route-state matrix must cover /admin/**");
      continue;
    }
    assert.ok(
      coveredRoutes.has(path),
      `Page ${path} from docs/architecture/routes.md is not covered in ## Route-state matrix`,
    );
  }

  return { matrixRows: matrixTable.rows.length, coveredCount: coveredRoutes.size };
}

/** Checks the unverified payment return guidance and its recovery links. */
export function checkPaymentReturnBoundary(paymentReturn) {
  assert.match(paymentReturn, /index:\s*false/);
  assert.match(paymentReturn, /payment status is not confirmed here/i);
  assert.match(paymentReturn, /before paying again, check your email for a receipt or contact your payment provider/i);
  for (const href of ["/cart", "/account", "/wall"]) {
    assert.ok(paymentReturn.includes(`href="${href}"`), `payment/return/page.tsx missing recovery link ${href}`);
  }
}

/** Verifies source-level error, redirect, metadata, and recovery boundaries match the doc. */
export function checkRouteBoundaries(root = DEFAULT_ROOT) {
  const notFound = readFileSync(join(root, "src/app/not-found.tsx"), "utf8");
  assert.match(notFound, /isn't on the desk/);
  for (const href of ["/make", "/wall", "/help"]) {
    assert.ok(notFound.includes(`href="${href}"`), `not-found.tsx missing recovery link ${href}`);
  }

  for (const file of ["src/app/error.tsx", "src/app/global-error.tsx"]) {
    const src = readFileSync(join(root, file), "utf8");
    assert.match(src, /The press jammed\./, `${file} missing desk error heading`);
    assert.match(src, /retry\(/, `${file} missing retry action`);
    for (const href of ["/make", "/wall", "/help"]) {
      assert.ok(src.includes(`href="${href}"`), `${file} missing recovery link ${href}`);
    }
  }

  const mapPage = readFileSync(join(root, "src/app/map/page.tsx"), "utf8");
  assert.match(mapPage, /permanentRedirect\(["']\/help["']\)/);

  const stubLabPage = readFileSync(join(root, "src/app/stub-lab/page.tsx"), "utf8");
  assert.match(stubLabPage, /index:\s*false,\s*follow:\s*false/);

  const paymentReturn = readFileSync(join(root, "src/app/payment/return/page.tsx"), "utf8");
  checkPaymentReturnBoundary(paymentReturn);

  const sharePage = readFileSync(join(root, "src/app/s/[token]/page.tsx"), "utf8");
  assert.match(sharePage, /index:\s*false,\s*follow:\s*false/);

  const wallPublicPage = readFileSync(join(root, "src/app/u/[token]/page.tsx"), "utf8");
  assert.match(wallPublicPage, /index:\s*false,\s*follow:\s*false/);
}

/** Runs all offline route inventory and state-matrix checks. */
export function runRouteChecks(root = DEFAULT_ROOT) {
  const results = [];
  const run = (name, fn) => {
    const detail = fn();
    results.push({ name, detail });
  };
  run("route inventory matches docs/architecture/routes.md without shadowing", () => checkRouteInventory(root));
  run("NAV_FREE and navigation routes match docs/architecture/routes.md", () => checkNavigationAlignment(root));
  run("route-state matrix covers every documented page with recovery actions", () => checkRouteMatrix(root));
  run("boundary pages implement documented redirects, robots, and recovery actions", () => checkRouteBoundaries(root));
  return results;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  let passed = 0;
  try {
    const results = runRouteChecks();
    for (const r of results) {
      passed++;
      console.log(`PASS ${r.name}`);
    }
    console.log(`${passed}/${results.length} route checks passed`);
  } catch (err) {
    console.error(`FAIL route checks: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
