/**
 * Regressions for the defects fixed in pi-cite (found in the executor-cite review) and carried over
 * here: XML decoding, author parsing, PubMed error replies, deduplication, Zotero ownership and
 * error hygiene, report output, Unicode handling, and cancellation.
 */
import assert from "node:assert/strict"
import { getEventListeners } from "node:events"
import test from "node:test"

import { fetchEuropePmcFulltext } from "../lib/europe-pmc.ts"
import { dedupeLiteraturePapers, searchLiterature } from "../lib/literature-search.ts"
import { parseAuthors, parsePubmedArticle, searchPubmed } from "../lib/pubmed.ts"
import { classifyExperimentType, extractAllExperiments, keywordMatch } from "../lib/report/experiments.ts"
import { buildReport } from "../lib/report/report.ts"
import { summarizePapers } from "../lib/report/synthesis.ts"
import { buildTableRows, rowsToMarkdown } from "../lib/report/table.ts"
import { pyDecimal } from "../lib/report/types.ts"
import { htmlDecode, sleep } from "../lib/shared.ts"
import type { PaperRecord } from "../lib/types.ts"
import { fetchAllZoteroTopItems } from "../lib/zotero.ts"

const ENV = ["NCBI_API_KEY", "ZOTERO_API_KEY", "ZOTERO_USER_ID", "ZOTERO_LIBRARY", "ZOTERO_GROUP_ID"] as const
const originalEnv = Object.fromEntries(ENV.map((name) => [name, process.env[name]]))
const originalFetch = globalThis.fetch

test.beforeEach(() => {
	for (const name of ENV) delete process.env[name]
})
test.afterEach(() => {
	globalThis.fetch = originalFetch
	for (const name of ENV) {
		if (originalEnv[name] === undefined) delete process.env[name]
		else process.env[name] = originalEnv[name]
	}
})

const json = (body: unknown, headers: Record<string, string> = {}) =>
	new Response(JSON.stringify(body), { headers: { "content-type": "application/json", ...headers } })

function mock(route: (url: URL) => Response | Promise<Response>) {
	globalThis.fetch = (async (input: RequestInfo | URL) => route(new URL(String(input)))) as typeof fetch
}

const isWellFormed = (text: string) => !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text)

test("XML decoding keeps escaped comparisons, strips markup, and decodes each entity once", () => {
	assert.equal(htmlDecode("Included ages &lt; 18 and excluded scores &gt; 8."), "Included ages < 18 and excluded scores > 8.")
	assert.equal(htmlDecode("IL-1<i>β</i> &amp; IL-18 at p&lt;0.05"), "IL-1 β & IL-18 at p<0.05")
	assert.equal(htmlDecode("&amp;lt; stays literal"), "&lt; stays literal")
	assert.equal(htmlDecode("&#946;-amyloid &#x3B1;-syn &unknown;"), "β-amyloid α-syn &unknown;")
	assert.equal(htmlDecode("<![CDATA[a < b && c > d]]> after"), "a < b && c > d after")
	const article = parsePubmedArticle(
		"<PubmedArticle><PMID>1</PMID><ArticleTitle>T</ArticleTitle><Abstract><AbstractText>Included ages &lt; 18 and excluded scores &gt; 8.</AbstractText></Abstract></PubmedArticle>",
	)
	assert.equal(article.abstract, "Included ages < 18 and excluded scores > 8.")
})

test("author parsing never merges parts of neighbouring authors", () => {
	const xml = `<AuthorList>
		<Author ValidYN="Y"><LastName>Smith</LastName></Author>
		<Author ValidYN="Y"><LastName>Lee</LastName><ForeName>Ada</ForeName><Initials>A</Initials></Author>
		<Author><CollectiveName>NLRP3 Consortium</CollectiveName></Author>
		<Author><LastName>O&apos;Neil</LastName><Initials>JK</Initials></Author>
	</AuthorList>`
	assert.deepEqual(parseAuthors(xml), ["Smith", "Ada Lee", "NLRP3 Consortium", "JK O'Neil"])
})

test("an HTTP 200 PubMed error object fails the search instead of returning no papers", async () => {
	for (const body of [{ esearchresult: { ERROR: "Invalid query syntax" } }, { error: "API key invalid" }, { header: {} }]) {
		mock(() => json(body))
		await assert.rejects(searchPubmed({ query: "x" }), /PubMed search failed/, JSON.stringify(body))
		await assert.rejects(searchLiterature({ pubmed_query: "x" }), /PubMed search failed/, JSON.stringify(body))
	}
	// NCBI's ordinary "nothing matched" reply is still an empty, successful search.
	mock(() => json({ esearchresult: { count: "0", idlist: [], errorlist: { phrasesnotfound: ["zzzz"] } } }))
	assert.equal((await searchPubmed({ query: "zzzz" })).count, 0)
})

test("PubMed errors never echo the NCBI API key", async () => {
	process.env.NCBI_API_KEY = "NCBI-SECRET-KEY"
	mock(() => new Response("oops", { status: 500, statusText: "Server Error" }))
	await assert.rejects(searchPubmed({ query: "x" }), (error: Error) => {
		assert.match(error.message, /^500 Server Error for https:\/\/eutils\.ncbi\.nlm\.nih\.gov\//)
		assert.match(error.message, /api_key=REDACTED/)
		assert.doesNotMatch(error.message, /SECRET/)
		return true
	})
})

test("deduplication merges groups bridged by a later record", () => {
	const papers: PaperRecord[] = [
		{ pmid: "111", title: "Study", source: "pubmed" },
		{ doi: "10.1000/x", title: "Study (Zotero copy)", source: "zotero", in_zotero: true, zotero_key: "Z1" },
		{ title: "Other", pmid: "999", source: "pubmed" },
		{ pmid: "111", doi: "10.1000/x", title: "Study", source: "pubmed" },
	]
	const merged = dedupeLiteraturePapers(papers)
	assert.equal(merged.length, 2)
	assert.equal(merged[0]!.pmid, "111")
	assert.equal(merged[0]!.doi, "10.1000/x")
	assert.equal(merged[0]!.zotero_key, "Z1")
	assert.deepEqual(merged[0]!.sources, ["pubmed", "zotero"])
	assert.equal(merged[1]!.pmid, "999")
	// A later record matching only the absorbed group's DOI joins the same paper.
	assert.equal(dedupeLiteraturePapers([...papers, { doi: "10.1000/X", title: "Study", source: "pubmed" }]).length, 2)
})

test("Markdown cells escape pipes so rows keep their columns", () => {
	const rows = buildTableRows([{ pmid: "1", doi: "10.1/a", pmcid: "PMC9", title: "A | B", abstract: "x" }])
	const line = rowsToMarkdown(rows).trimEnd().split("\n").at(-1)!
	const cells = line.slice(2, -2).split(/(?<!\\) \| /)
	assert.equal(cells.length, Object.keys(rows[0]!).length)
	assert.ok(line.includes("https://doi.org/10.1/a \\| https://www.ncbi.nlm.nih.gov/pmc/articles/PMC9/"))
	assert.ok(line.includes("A \\| B"))
})

test("ownership is Unknown unless a complete scan checked the paper", async () => {
	process.env.ZOTERO_API_KEY = "k"
	const zoteroItem = (key: string, doi: string) => ({ key, version: 1, data: { key, itemType: "journalArticle", title: `Item ${key}`, DOI: doi } })
	const route = (total: number) => (url: URL) => {
		if (url.pathname.endsWith("esearch.fcgi")) return json({ esearchresult: { idlist: ["1", "2"], count: "2" } })
		if (url.pathname.endsWith("efetch.fcgi")) {
			return new Response(`<PubmedArticle><PMID>1</PMID><ArticleTitle>Owned</ArticleTitle><ELocationID EIdType="doi">10.1/owned</ELocationID></PubmedArticle>
				<PubmedArticle><PMID>2</PMID><ArticleTitle>Other</ArticleTitle><ELocationID EIdType="doi">10.1/other</ELocationID></PubmedArticle>`)
		}
		if (url.pathname === "/keys/current") return json({ userID: 7 })
		return json([zoteroItem("Z1", "10.1/owned")], { "Total-Results": String(total) })
	}

	mock(route(1))
	const complete = await searchLiterature({ pubmed_query: "x" })
	assert.deepEqual(
		complete.papers.map((paper) => paper.in_zotero),
		[true, false],
	)

	mock(route(5000))
	const partial = await searchLiterature({ pubmed_query: "x" })
	assert.deepEqual(
		partial.papers.map((paper) => paper.in_zotero),
		[true, undefined],
	)
	assert.deepEqual(partial.providers.zotero, { searched: true, count: 1, query: "ownership scan", total: 5000 })

	const table = (papers: PaperRecord[]) => buildTableRows(papers).map((row) => row["In Zotero"])
	assert.deepEqual(table(complete.papers), ["Yes", "No"])
	assert.deepEqual(table(partial.papers), ["Yes", "Unknown"])
	assert.deepEqual(table([{ title: "never checked" }]), ["Unknown"])
})

test("a cancelled Zotero ownership scan fails the search instead of returning unchecked papers", async () => {
	process.env.ZOTERO_API_KEY = "k"
	const controller = new AbortController()
	mock((url) => {
		if (url.pathname.endsWith("esearch.fcgi")) return json({ esearchresult: { idlist: ["1"], count: "1" } })
		if (url.pathname.endsWith("efetch.fcgi")) return new Response("<PubmedArticle><PMID>1</PMID><ArticleTitle>T</ArticleTitle></PubmedArticle>")
		controller.abort()
		throw new Error("network gone")
	})
	await assert.rejects(searchLiterature({ pubmed_query: "x" }, controller.signal), /Request aborted/)
})

test("a Zotero failure reports status and path, never the response body", async () => {
	process.env.ZOTERO_API_KEY = "ZOTERO-SECRET-ECHO"
	mock((url) => {
		if (url.hostname === "eutils.ncbi.nlm.nih.gov") {
			return url.pathname.endsWith("esearch.fcgi")
				? json({ esearchresult: { idlist: ["1"], count: "1" } })
				: new Response("<PubmedArticle><PMID>1</PMID><ArticleTitle>T</ArticleTitle></PubmedArticle>")
		}
		return new Response("Invalid key ZOTERO-SECRET-ECHO", { status: 403, statusText: "Forbidden" })
	})
	const result = await searchLiterature({ pubmed_query: "x" })
	const zotero = result.providers.zotero
	assert.ok(zotero && !zotero.searched)
	assert.match(zotero.reason, /^Zotero API 403( Forbidden)? for \/keys\/current$/)
	assert.doesNotMatch(JSON.stringify(result), /SECRET/)
})

test("Zotero pagination never follows a next link off api.zotero.org", async () => {
	const requested: string[] = []
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		requested.push(String(input))
		return json([{ key: "A", version: 1, data: { key: "A", itemType: "journalArticle", title: "A" } }], {
			"Total-Results": "300",
			Link: '<https://evil.example/users/7/items/top?start=100>; rel="next"',
		})
	}) as typeof fetch
	const { items } = await fetchAllZoteroTopItems({ apiKey: "k", library: { type: "user", id: "7" } })
	assert.equal(items.length, 1)
	assert.deepEqual(
		requested.map((url) => new URL(url).hostname),
		["api.zotero.org"],
	)
})

test("keyword matching uses Unicode word boundaries like Python's re", () => {
	assert.equal(classifyExperimentType("βHeLa cells were imaged"), "unclassified")
	assert.equal(classifyExperimentType("β HeLa cells"), "in_vitro")
	assert.equal(keywordMatch("éin vivo", ["in vivo"]), false)
	assert.equal(keywordMatch("_mice", ["mice"]), false)
	assert.equal(keywordMatch("phospho-ERK", ["phospho-"]), true)
	assert.equal(keywordMatch("phospho- ERK", ["phospho-"]), false)
})

test("finding sentences and Europe PMC excerpts are cut on code-point boundaries", async () => {
	const sentence = `In vitro cells showed that treatment significantly reduced ${"𝛼".repeat(300)} levels.`
	const finding = extractAllExperiments([{ title: "", abstract: sentence }]).experiments[0]!.key_findings
	assert.equal(Array.from(finding).length, 300)
	assert.ok(isWellFormed(finding))

	globalThis.fetch = (async (input: RequestInfo | URL) =>
		String(input).includes("/search?")
			? json({ hitCount: 1, resultList: { result: [{ source: "PMC", id: "PMC5", pmcid: "PMC5", isOpenAccess: "Y" }] } })
			: new Response(`<article><body><sec><title>Results</title><p>𝛼𝛽 effect</p></sec></body></article>`)) as typeof fetch
	for (const max_chars of [1, 2, 3]) {
		const result = await fetchEuropePmcFulltext({ identifier: "PMC5", sections: ["results"], max_chars })
		if (result.status !== "full_text") throw new Error("expected full text")
		const text = result.sections[0]!.text
		assert.ok(isWellFormed(text), `max_chars ${max_chars}: ${JSON.stringify(text)}`)
		assert.ok(text.length <= max_chars)
		assert.equal(result.returned_chars, text.length)
		assert.equal(result.truncated, true)
	}
})

test("Europe PMC decodes each entity once", async () => {
	globalThis.fetch = (async (input: RequestInfo | URL) =>
		String(input).includes("/search?")
			? json({ hitCount: 1, resultList: { result: [{ source: "PMC", id: "PMC5", pmcid: "PMC5", isOpenAccess: "Y" }] } })
			: new Response(`<article><body><sec><title>Results</title><p>p &#38;lt; 0.05 and a &amp;gt; b</p></sec></body></article>`)) as typeof fetch
	const result = await fetchEuropePmcFulltext({ identifier: "PMC5", sections: ["results"] })
	if (result.status !== "full_text") throw new Error("expected full text")
	assert.equal(result.sections[0]!.text, "p &lt; 0.05 and a &gt; b")
})

test("extracted experiments reach papers without identifiers, and curated ones get the same deliverables", () => {
	const result = buildReport({ papers: [{ title: "HeLa cells" }, { title: "Mice in vivo" }], mode: "preclinical" })
	const rows = result.files["paper_summary_table.csv"]!.split("\r\n")
	assert.match(rows[1]!, /,in_vitro,HeLa,/)
	assert.match(rows[2]!, /,in_vivo,,/)

	const extracted = buildReport({ papers: [{ pmid: "1", title: "HeLa cells" }], mode: "preclinical" })
	const curated = buildReport({ papers: [{ pmid: "1", title: "HeLa cells" }], mode: "preclinical", experiments: extracted.experiments })
	assert.equal(curated.files["experiment_extraction.csv"], extracted.files["experiment_extraction.csv"])
	assert.deepEqual(curated.extraction, { processed: 1, in_vitro: 1, in_vivo: 0, both: 0, unclassified: 0 })
})

test("years written with non-ASCII decimal digits count toward the year range", () => {
	assert.equal(pyDecimal("２０２４"), 2024)
	assert.equal(pyDecimal("²"), undefined)
	assert.deepEqual(summarizePapers([{ year: "２０２４" }, { year: 2019 }, { year: "n.d." }]).year_range, [2019, 2024])
})

test("sleep removes its abort listener and rejects a pre-aborted signal", async () => {
	const controller = new AbortController()
	await sleep(1, controller.signal)
	assert.equal(getEventListeners(controller.signal, "abort").length, 0)
	controller.abort()
	await assert.rejects(sleep(10_000, controller.signal), /Request aborted/)
	assert.equal(getEventListeners(controller.signal, "abort").length, 0)
})
