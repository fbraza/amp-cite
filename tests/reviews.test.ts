import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import { parseCiteReportInput, writeCiteReport } from "../lib/cite-report.ts"
import { writeLiteraturePane } from "../lib/literature-pane.ts"
import { findReviews, listLiteratureReviews, recordLiteratureReview } from "../lib/report/review.ts"

const paper = (pmid: string, extra: Record<string, unknown> = {}) => ({
	pmid,
	title: `Paper ${pmid}`,
	abstract: "An abstract.",
	authors: ["Smith J", "Doe A", "Lee K", "Kim H", "Park S"],
	journal: "Nature",
	year: 2024,
	publication_types: ["Journal Article", "Review", "Research Support"],
	...extra,
})

async function withDirectory(run: (directory: string) => Promise<void>) {
	const directory = await mkdtemp(join(tmpdir(), "amp-cite-reviews-"))
	try {
		await run(directory)
	} finally {
		await rm(directory, { recursive: true, force: true })
	}
}

const report = async (cwd: string, params: Record<string, unknown>) => writeCiteReport(parseCiteReportInput(params), cwd)

/** The page's embedded data, as its script reads it. */
async function paneData(path: string) {
	const html = await readFile(path, "utf8")
	const match = /<script type="application\/json" id="literature-data">([\s\S]*?)<\/script>/.exec(html)
	assert.ok(match, "the page embeds its data in one script element")
	return JSON.parse(match[1]!)
}

test("cite_report saves a review folder, and a rewrite keeps its creation and artifact id but makes it pending", async () => {
	await withDirectory(async (cwd) => {
		const first = await report(cwd, { review_name: "nlrp3_in_alzheimers", papers: [paper("1")], queries: ["NLRP3[tiab]"], topic: "NLRP3" })
		const folder = join(cwd, "literature_review", "nlrp3_in_alzheimers")
		assert.equal(first.output_dir, join(folder, "outputs"))
		assert.ok(existsSync(join(folder, "outputs", "literature_report.md")))
		const saved = JSON.parse(await readFile(join(folder, "review.json"), "utf8"))
		assert.equal(saved.schema_version, 1)
		assert.deepEqual(saved.queries, ["NLRP3[tiab]"])
		assert.equal(saved.paper_count, 1)
		assert.deepEqual(saved.files.sort(), ["outputs/analysis_object.json", "outputs/literature_report.md", "outputs/paper_summary_table.csv"])
		assert.match(await readFile(join(folder, ".INFO"), "utf8"), /not online: pending/)

		await recordLiteratureReview(
			{ review_name: "nlrp3_in_alzheimers", status: "online", artifact_id: "a-1", artifact_url: "https://ampcode.com/artifacts/a-1", version: 3 },
			cwd,
		)
		assert.equal(existsSync(join(folder, ".INFO")), false, "an online report needs no .INFO")
		const second = await report(cwd, { review_name: "nlrp3_in_alzheimers", papers: [paper("1"), paper("2")] })
		assert.equal(second.review?.status, "pending")
		assert.equal(second.review?.review.created_at, saved.created_at)
		assert.equal(second.review?.review.artifact.id, "a-1", "the next publish updates the same artifact")
		assert.equal(second.review?.review.paper_count, 2)
		assert.equal(second.review?.review.topic, "nlrp3 in alzheimers")

		await assert.rejects(report(cwd, { review_name: "Bad Name", papers: [paper("1")] }), /review_name must be 3 to 7 words/)
		await assert.rejects(report(cwd, { review_name: "a_b_c", output_dir: "x", papers: [paper("1")] }), /not both/)
	})
})

test("reviews are found at any depth below a folder, newest first, skipping tool folders and reporting broken ones", async () => {
	await withDirectory(async (cwd) => {
		const at = async (base: string, name: string, when: string) => {
			await report(join(cwd, base), { review_name: name, papers: [paper("1")] })
			const path = join(cwd, base, "literature_review", name, "review.json")
			const review = JSON.parse(await readFile(path, "utf8"))
			await writeFile(path, JSON.stringify({ ...review, updated_at: when }))
		}
		await at(".", "top_level_review", "2026-02-01T00:00:00.000Z")
		await at("results", "results_level_review", "2026-01-01T00:00:00.000Z")
		await at("projects/kidney/2025/q4", "deeply_nested_review", "2026-03-01T00:00:00.000Z")
		await at("node_modules/pkg", "ignored_dependency_review", "2026-04-01T00:00:00.000Z")
		await at(".cache", "ignored_hidden_review", "2026-04-01T00:00:00.000Z")
		await mkdir(join(cwd, "results/literature_review/no_manifest_folder"), { recursive: true })
		await mkdir(join(cwd, "results/literature_review/broken_manifest_here"), { recursive: true })
		await writeFile(join(cwd, "results/literature_review/broken_manifest_here/review.json"), "{")

		const { reviews, problems, partial } = await findReviews(cwd)
		assert.deepEqual(
			reviews.map((entry) => [entry.review.name, entry.where]),
			[
				["deeply_nested_review", "projects/kidney/2025/q4"],
				["top_level_review", ""],
				["results_level_review", "results"],
			],
		)
		assert.equal(reviews[0]!.base_dir, join(cwd, "projects/kidney/2025/q4"))
		assert.equal(partial, false)
		assert.equal(problems.length, 1)
		assert.match(problems[0]!, /broken_manifest_here\/review\.json is not valid JSON/)

		// A literature_review folder, or a review folder, lists its own reviews only.
		assert.deepEqual((await findReviews(join(cwd, "results/literature_review"))).reviews.map((entry) => entry.review.name), ["results_level_review"])
		assert.deepEqual((await findReviews(join(cwd, "literature_review/top_level_review"))).reviews.map((entry) => entry.where), [""])

		// A review recorded through its base_dir, then listed as not online.
		await recordLiteratureReview({ review_name: "deeply_nested_review", base_dir: "projects/kidney/2025/q4", status: "failed", error: "HTTP 503" }, cwd)
		await recordLiteratureReview(
			{ review_name: "top_level_review", status: "online", artifact_id: "a", artifact_url: "https://x/a", version: 1, expires_at: "2000-01-01T00:00:00Z" },
			cwd,
		)
		const listed = await listLiteratureReviews({ unsynced: true }, cwd)
		assert.deepEqual(
			listed.reviews.map((entry) => [entry.review.name, entry.status]),
			[
				["deeply_nested_review", "failed"],
				["top_level_review", "expired"],
				["results_level_review", "pending"],
			],
		)
	})
})

test("literature_pane writes one page embedding every review's paper cards, safely", async () => {
	await withDirectory(async (cwd) => {
		const hostile = "A </script><script>alert(1)</script> title"
		await report(cwd, { review_name: "screened_only_review", papers: [paper("11", { title: hostile, pmcid: "PMC1", in_zotero: true })] })
		await report(join(cwd, "results"), { review_name: "with_search_results", papers: [paper("21")] })
		const searched = Array.from({ length: 30 }, (_, index) => paper(String(100 + index), { in_zotero: index % 2 === 0 }))
		await writeFile(join(cwd, "results/literature_review/with_search_results/outputs/search_results.json"), JSON.stringify({ papers: searched }))

		const result = await writeLiteraturePane({}, cwd)
		assert.equal(result.html_path, join(cwd, "literature_review", "literature_pane.html"))
		assert.equal(result.reviews, 2)
		assert.equal(result.papers, 31)
		const html = await readFile(result.html_path, "utf8")
		assert.equal(html.match(/<\/script>/g)!.length, 2, "an embedded title cannot close a script element")
		const data = await paneData(result.html_path)
		const byName = Object.fromEntries(data.reviews.map((review: { name: string }) => [review.name, review]))
		const screened = byName.screened_only_review
		assert.equal(screened.papers.items[0].title, hostile)
		assert.deepEqual(screened.papers.items[0].authors, ["Smith J", "Doe A", "Lee K", "Kim H"])
		assert.deepEqual(screened.papers.items[0].types, ["Journal Article", "Review"])
		assert.equal(screened.papers.items[0].inPmc, true)
		assert.equal(screened.papers.items[0].inZotero, true)
		// search_results.json, every paper searched, comes before the screened papers.
		assert.equal(byName.with_search_results.papers.items.length, 30)
		assert.equal(byName.with_search_results.where, "results")

		// The page is built in the reader's Amp palette; a token the palette leaves out comes from theme-0.
		const themed = await readFile((await writeLiteraturePane({ theme: "theme-3", output_path: "themed.html" }, cwd)).html_path, "utf8")
		assert.match(themed, /--pane-bg: var\(--background, light-dark\(#fbfafe, #0e0c17\)\)/)
		assert.match(themed, /--pane-success: var\(--success, light-dark\(#059669, #34d399\)\)/)
		assert.match(themed, /--pane-link: var\(--link, light-dark\(#286bbd, #6ca0e0\)\)/)
		await assert.rejects(writeLiteraturePane({ theme: "theme-9" }, cwd))

		const empty = await writeLiteraturePane({ folder: "nowhere_yet", output_path: "pane.html" }, cwd)
		assert.equal(empty.reviews, 0)
		assert.deepEqual((await paneData(empty.html_path)).reviews, [])
	})
})
