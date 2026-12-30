/**
 * The Literature pane as one self-contained HTML page, for a `pages` artifact: the reviews saved
 * in or below a folder, newest first, with where each lives and whether its report is online, and
 * each review's papers as cards, 25 at a time. It is pi-cite's Pi Roam Literature pane, except
 * that an artifact cannot read the folder when it opens: the reviews and paper cards are read
 * here and embedded in the page, so the page is a snapshot until it is written again.
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises"
import { basename, dirname, join, relative } from "node:path"

import { findReviews, REVIEW_FOLDER } from "./report/review.ts"
import { enumParam, resolvePath, stringParam } from "./shared.ts"

/** A paper as its card shows it: the first authors only (a card names three, then "et al."). */
export type PaperCard = {
	pmid?: string
	title: string
	authors: string[]
	journal?: string
	year?: number
	inZotero?: boolean
	inPmc: boolean
	types: string[]
}

export type PanePapers = { kind: "papers"; items: PaperCard[] } | { kind: "none" } | { kind: "tooLarge" }

/**
 * Amp's color palettes (Settings, Appearance, Color Palette; the color_theme setting), as Amp's
 * stylesheet defines them: [light, dark] per token. A theme that leaves a token out uses theme-0's.
 * Amp does not pass its theme into a pages artifact, so the page is built in the reader's palette.
 */
export const AMP_THEMES = {
	"theme-0": {
		background: ["#fafaf8", "#0b0d0b"],
		foreground: ["#0b0d0b", "#f6fff5"],
		"muted-foreground": ["#595959", "#9ca49c"],
		muted: ["#ebebeb", "#878b861a"],
		border: ["#878b8633", "#878b8633"],
		link: ["#286bbd", "#6ca0e0"],
		success: ["#2f8052", "#54b879"],
		warning: ["#a07013", "#d6a038"],
		destructive: ["#c44f4a", "#d67670"],
	},
	"theme-1": {
		background: ["#fafafa", "#0c0c0c"],
		foreground: ["#0c0c0c", "#fafafa"],
		"muted-foreground": ["#595959", "#a3a3a3"],
		muted: ["#ebebeb", "#8989891a"],
		border: ["#89898933", "#89898933"],
	},
	"theme-2": {
		background: ["#fffafa", "#160b0c"],
		foreground: ["#241011", "#fff6f5"],
		"muted-foreground": ["#6c4b49", "#b9a09f"],
		muted: ["#f2e9e9", "#da17101a"],
		border: ["#964e4c33", "#e184802e"],
	},
	"theme-3": {
		background: ["#fbfafe", "#0e0c17"],
		foreground: ["#171428", "#f7f5fd"],
		"muted-foreground": ["#5a546a", "#a9a3b9"],
		muted: ["#ece9f1", "#482e8129"],
		border: ["#60518833", "#a592e52e"],
		success: ["#059669", "#34d399"],
		destructive: ["#dc2626", "#f87171"],
	},
	"theme-4": {
		background: ["#fcfbf6", "#090d12"],
		foreground: ["#090d12", "#f6f7f9"],
		"muted-foreground": ["#4f5057", "#a3a6ad"],
		muted: ["#efede6", "#9d9fa61a"],
		border: ["#4f505733", "#9d9fa62e"],
	},
	"theme-5": {
		background: ["#f8fafc", "#0b121a"],
		foreground: ["#0e1d2c", "#f3f6f9"],
		"muted-foreground": ["#4e5d6c", "#a3b0bf"],
		muted: ["#e9eef3", "#7d91aa14"],
		border: ["#39556e33", "#8b96a72e"],
	},
	"theme-6": {
		background: ["#ffffff", "#000000"],
		foreground: ["#0c0c0c", "#f5f5f5"],
		"muted-foreground": ["#595959", "#a3a3a3"],
		muted: ["#ebebeb", "#9696961f"],
		border: ["#89898933", "#9696963d"],
	},
} as const satisfies Record<string, Partial<Record<keyof (typeof AMP_THEME_TOKENS), readonly [string, string]>>>

/** The page's colors, each from its Amp token. */
const AMP_THEME_TOKENS = {
	background: "pane-bg",
	foreground: "pane-text",
	"muted-foreground": "pane-muted",
	muted: "pane-hover",
	border: "pane-line",
	link: "pane-link",
	success: "pane-success",
	warning: "pane-warning",
	destructive: "pane-danger",
} as const

export type AmpTheme = keyof typeof AMP_THEMES
export const AMP_THEME_NAMES = Object.keys(AMP_THEMES) as AmpTheme[]

/** The page's color variables in `theme`. Amp's own tokens still win where a host sets them. */
function themeCss(theme: AmpTheme): string {
	const palette: Partial<Record<string, readonly [string, string]>> = { ...AMP_THEMES["theme-0"], ...AMP_THEMES[theme] }
	const lines = Object.entries(AMP_THEME_TOKENS).map(([token, name]) => {
		const [light, dark] = palette[token]!
		return `\t--${name}: var(--${token}, light-dark(${light}, ${dark}));`
	})
	return `:root {\n\tcolor-scheme: light dark;\n${lines.join("\n")}\n\t--pane-mono: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);\n}\n`
}

/** The largest papers file read: past it a review's papers are `tooLarge`. */
export const PAPERS_FILE_MAX = 64 * 1024 * 1024

/** The papers files of a review, in the order they are tried: every paper searched, else the screened ones. */
const PAPERS_FILES = ["outputs/search_results.json", "outputs/analysis_object.json"]

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value)
const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined)
const texts = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [])
const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value)

/** A paper record's card; undefined for one with no title. Hand-edited records are read loosely: a numeric PMID or year, authors as one "; "-separated string. */
export function paperCard(item: unknown): PaperCard | undefined {
	if (!isRecord(item)) return undefined
	const title = text(item.title)
	if (title === undefined) return undefined
	const pmid = typeof item.pmid === "number" ? String(item.pmid) : text(item.pmid)
	const year = typeof item.year === "number" ? item.year : Number.parseInt(text(item.year) ?? "", 10)
	const authors = typeof item.authors === "string" ? item.authors.split(/;\s*/).filter(Boolean) : texts(item.authors)
	const journal = text(item.journal)
	return {
		...(pmid === undefined ? {} : { pmid: clip(pmid, 32) }),
		title: clip(title, 2000),
		authors: authors.slice(0, 4).map((name) => clip(name, 300)),
		...(journal === undefined ? {} : { journal: clip(journal, 500) }),
		...(Number.isFinite(year) ? { year: Math.trunc(year) } : {}),
		...(typeof item.in_zotero === "boolean" ? { inZotero: item.in_zotero } : {}),
		inPmc: text(item.pmcid) !== undefined,
		types: texts(item.publication_types).slice(0, 2).map((type) => clip(type, 200)),
	}
}

/** The cards of a review's papers file. */
export async function reviewPapers(folder: string): Promise<PanePapers> {
	for (const name of PAPERS_FILES) {
		const path = join(folder, name)
		const info = await stat(path).catch(() => undefined)
		if (!info?.isFile()) continue
		if (info.size > PAPERS_FILE_MAX) return { kind: "tooLarge" }
		let json: unknown
		try {
			json = JSON.parse(await readFile(path, "utf8"))
		} catch {
			continue
		}
		const list = Array.isArray(json) ? json : isRecord(json) ? json.papers : undefined
		if (Array.isArray(list)) return { kind: "papers", items: list.flatMap((item) => paperCard(item) ?? []) }
	}
	return { kind: "none" }
}

export type LiteraturePaneResult = {
	tool: "literature_pane"
	/** The page to publish as a `pages` artifact. */
	html_path: string
	folder: string
	theme: AmpTheme
	reviews: number
	papers: number
	bytes: number
	partial: boolean
	problems: string[]
}

/** The page, from the reviews at or below `folder`. */
export async function buildLiteraturePane(folder: string, theme: AmpTheme = "theme-0", now = new Date()) {
	const { reviews, problems, partial } = await findReviews(folder, now)
	const rows = []
	let papers = 0
	for (const entry of reviews) {
		const { review } = entry
		const read = await reviewPapers(entry.folder)
		if (read.kind === "papers") papers += read.items.length
		const { status, url, version, expires_at, error } = review.artifact
		rows.push({
			key: relative(folder, entry.folder) || review.name,
			folder: entry.folder,
			where: entry.where,
			name: review.name,
			topic: review.topic,
			paperCount: review.paper_count,
			updatedAt: review.updated_at,
			queries: review.queries,
			artifact: { status, url, version, expiresAt: expires_at, error },
			papers: read,
		})
	}
	const data = { builtAt: now.toISOString(), folder, partial, problems, reviews: rows }
	return { html: paneHtml(data, theme), reviews: rows.length, papers, partial, problems }
}

/** Where the page goes by default: beside the reviews, in the folder's literature_review/. */
async function defaultPath(folder: string): Promise<string> {
	const isReview = (await stat(join(folder, "review.json")).catch(() => undefined))?.isFile() ?? false
	const holder = isReview || basename(folder) === REVIEW_FOLDER ? folder : join(folder, REVIEW_FOLDER)
	return join(holder, "literature_pane.html")
}

export async function writeLiteraturePane(input: Record<string, unknown>, workspaceRoot: string): Promise<LiteraturePaneResult> {
	const folder = resolvePath(workspaceRoot, stringParam(input, "folder") ?? ".")
	const given = stringParam(input, "output_path")
	const htmlPath = given === undefined ? await defaultPath(folder) : resolvePath(workspaceRoot, given)
	const theme = enumParam(input, "theme", AMP_THEME_NAMES) ?? "theme-0"
	const pane = await buildLiteraturePane(folder, theme)
	await mkdir(dirname(htmlPath), { recursive: true })
	await writeFile(htmlPath, pane.html, "utf8")
	return {
		tool: "literature_pane",
		html_path: htmlPath,
		folder,
		theme,
		reviews: pane.reviews,
		papers: pane.papers,
		bytes: Buffer.byteLength(pane.html),
		partial: pane.partial,
		problems: pane.problems,
	}
}

/** JSON safe inside a <script> element: no "<" can close it or open a comment. */
function scriptJson(value: unknown): string {
	return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029")
}

function paneHtml(data: unknown, theme: AmpTheme): string {
	return PAGE_HEAD + themeCss(theme) + PAGE_STYLE + scriptJson(data) + PAGE_TAIL
}

// The page. Its script uses no template literals, so this file's template literal holds it as is.
const PAGE_HEAD = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Literature reviews</title>
<style>
`

const PAGE_STYLE = `* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; background: var(--pane-bg); color: var(--pane-text); font: 13px/20px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", "Noto Sans", Arial, sans-serif; }
main { max-width: 44rem; margin: 0 auto; padding: 1.5rem 1.25rem 3rem; }
a { color: var(--pane-link); }
button { font: inherit; color: inherit; }
:focus-visible { outline: 2px solid var(--pane-link); outline-offset: 2px; }
h1 { margin: 0; font-size: 1.25rem; line-height: 1.3; font-weight: 600; }
h2 { margin: 0.25rem 0 0.35rem; font-size: 1.0625rem; line-height: 1.35; font-weight: 600; text-wrap: balance; }
.head { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.75rem; padding-bottom: 0.6rem; border-bottom: 1px solid var(--pane-line); }
.sub, .meta, .authors, .list-end, .note { color: var(--pane-muted); font-size: 0.8125rem; }
.sub { margin: 0.2rem 0 0; }
.meta { display: flex; flex-wrap: wrap; align-items: center; gap: 0.4rem; }
.review { display: flex; align-items: center; gap: 0.6rem; padding: 0.65rem 0; border-bottom: 1px solid var(--pane-line); }
.review-main { display: flex; flex: 1; flex-direction: column; gap: 0.2rem; min-width: 0; color: var(--pane-text); text-decoration: none; }
.review-main:hover .topic { text-decoration: underline; }
.topic { font-weight: 600; }
.where { min-width: 0; max-width: 100%; overflow: hidden; font-size: 0.75rem; font-family: var(--pane-mono); text-overflow: ellipsis; white-space: nowrap; }
.action { flex: none; display: inline-flex; align-items: center; min-height: 1.75rem; padding: 0.15rem 0.6rem; border: 1px solid var(--pane-line); border-radius: 0.375rem; background: none; color: var(--pane-text); font-size: 0.8125rem; font-weight: 500; text-decoration: none; cursor: pointer; white-space: nowrap; }
.action:hover { background: var(--pane-hover); }
.action:disabled { cursor: default; color: var(--pane-muted); }
.back { display: inline-block; padding: 0.25rem 0; color: var(--pane-muted); font-size: 0.8125rem; text-decoration: none; }
.back:hover { color: var(--pane-text); }
.paper { display: flex; flex-direction: column; gap: 0.2rem; padding: 0.65rem 0; border-bottom: 1px solid var(--pane-line); }
.title { font-weight: 600; }
.journal { font-style: italic; }
.tags { display: flex; flex-wrap: wrap; gap: 0.35rem; padding-top: 0.2rem; }
.tag { padding: 0 0.35rem; border: 1px solid var(--pane-line); border-radius: 0.3rem; color: var(--pane-muted); font-size: 0.75rem; white-space: nowrap; }
/* Status tags: Amp's status colors as text on a wash of themselves, the text darkened in light themes to keep 4.5:1. */
.tag.positive { border-color: transparent; background: color-mix(in srgb, var(--pane-success) 14%, transparent); color: light-dark(color-mix(in srgb, var(--pane-success) 80%, black), var(--pane-success)); font-weight: 600; }
.tag.information { border-color: transparent; background: color-mix(in srgb, var(--pane-link) 14%, transparent); color: light-dark(color-mix(in srgb, var(--pane-link) 80%, black), var(--pane-link)); }
.tag.warning { border-color: transparent; background: color-mix(in srgb, var(--pane-warning) 14%, transparent); color: light-dark(color-mix(in srgb, var(--pane-warning) 80%, black), var(--pane-warning)); }
.tag.negative { border-color: transparent; background: color-mix(in srgb, var(--pane-danger) 14%, transparent); color: light-dark(color-mix(in srgb, var(--pane-danger) 80%, black), var(--pane-danger)); }
.list-end { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; padding: 0.75rem 0; }
.note { margin: 0.75rem 0; }
details { margin: 0.4rem 0; }
summary { cursor: pointer; color: var(--pane-link); font-size: 0.8125rem; }
details ul { margin: 0.4rem 0 0; padding-left: 1.1rem; font-size: 0.8125rem; }
code { font-size: 0.8em; font-family: var(--pane-mono); overflow-wrap: anywhere; }
@media (pointer: coarse) { body { font-size: 15px; line-height: 22px; } .action { min-height: 2.75rem; } }
</style>
</head>
<body>
<main id="pane" aria-live="polite"></main>
<script type="application/json" id="literature-data">`

const PAGE_TAIL = `</script>
<script>
(function () {
	var DATA = JSON.parse(document.getElementById("literature-data").textContent);
	var PAGE = 25;
	var pane = document.getElementById("pane");
	var shown = {};
	var listScroll = 0;
	var observer;

	function esc(value) {
		return String(value == null ? "" : value).replace(/[&<>"']/g, function (c) {
			return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
		});
	}
	function count(n, one, many) { return n === 1 ? "1 " + one : n + " " + many; }
	function day(iso) { var d = new Date(iso); return isNaN(d.getTime()) ? "" : d.toLocaleDateString(); }
	function statusOf(review) {
		var a = review.artifact;
		if (a.status === "online" && a.expiresAt && Date.parse(a.expiresAt) <= Date.now()) return "expired";
		return a.status;
	}
	function find(key) {
		for (var i = 0; i < DATA.reviews.length; i++) if (DATA.reviews[i].key === key) return DATA.reviews[i];
		return null;
	}
	function current() {
		var hash = location.hash.slice(1);
		try { hash = decodeURIComponent(hash); } catch (e) {}
		return hash.indexOf("review/") === 0 ? find(hash.slice(7)) : null;
	}
	// A message for the thread, put in Amp's editor. Amp shows these buttons where the reader can send; offline they stay hidden.
	function sendButton(label, message) {
		var visible = window.amp && typeof window.amp.send === "function";
		return '<button type="button" class="action" data-amp-action="send" data-amp-message="' + esc(message) + '"' + (visible ? "" : " hidden") + ">" + esc(label) + "</button>";
	}
	function reportControl(review) {
		var status = statusOf(review);
		if (status === "online" && review.artifact.url) {
			return '<a class="action" href="' + esc(review.artifact.url) + '" target="_blank" rel="noreferrer" title="Open the report artifact">Report ↗</a>';
		}
		var verb = status === "pending" ? "Publish" : "Publish again";
		return sendButton(verb, "Publish the literature report of the review " + review.name + " (" + review.folder + "/outputs/literature_report.md) as an Amp artifact, record it with literature_review_record, then rebuild the literature pane.");
	}
	function statusTags(review) {
		var status = statusOf(review);
		if (status === "failed") return '<span class="tag negative" title="' + esc(review.artifact.error || "") + '">Upload failed</span>';
		if (status === "expired") return '<span class="tag warning">Expired</span>';
		return "";
	}

	function renderList() {
		var reviews = DATA.reviews;
		var papers = 0;
		for (var i = 0; i < reviews.length; i++) if (reviews[i].papers.kind === "papers") papers += reviews[i].papers.items.length;
		var html = '<div class="head"><div><h1>Literature</h1><p class="sub">' +
			(reviews.length ? esc(count(reviews.length, "review", "reviews")) + " · " + esc(count(papers, "paper", "papers")) + " · " : "") +
			"Built " + esc(day(DATA.builtAt)) + ' from <code title="' + esc(DATA.folder) + '">' + esc(DATA.folder.split("/").pop() || DATA.folder) + "</code></p></div>" +
			sendButton("Rebuild", "Rebuild the literature pane of " + DATA.folder + " with literature_pane in my current Amp color palette (my color_theme setting) and republish this artifact.") + "</div>";
		if (!reviews.length) html += '<p class="note">No saved reviews in or below this folder yet. Ask for a literature review, and it will show here.</p>';
		for (var j = 0; j < reviews.length; j++) {
			var r = reviews[j];
			html += '<div class="review" data-review="' + esc(r.key) + '"><a class="review-main" href="#review/' + encodeURIComponent(r.key) + '">' +
				'<span class="topic">' + esc(r.topic) + '</span><span class="meta"><span>' + esc(count(r.paperCount, "paper", "papers")) + "</span>" +
				(day(r.updatedAt) ? "<span>" + esc(day(r.updatedAt)) + "</span>" : "") +
				(r.where ? '<span class="where" title="' + esc(r.folder) + '">' + esc(r.where) + "</span>" : "") +
				statusTags(r) + "</span></a>" + reportControl(r) + "</div>";
		}
		if (DATA.partial) html += '<p class="note">The folder is large: the search stopped at its bounds, so some reviews deeper down may be missing. Build the pane from a folder closer to them.</p>';
		if (DATA.problems.length) {
			html += "<details><summary>" + esc(count(DATA.problems.length, "review could not be read", "reviews could not be read")) + "</summary><ul>";
			for (var k = 0; k < DATA.problems.length; k++) html += "<li><code>" + esc(DATA.problems[k]) + "</code></li>";
			html += "</ul></details>";
		}
		return html;
	}

	function card(p) {
		var authors = p.authors.length === 0 ? "Authors unknown" : p.authors.slice(0, 3).join(", ") + (p.authors.length > 3 ? " et al." : "");
		var parts = [];
		if (p.journal) parts.push('<span class="journal">' + esc(p.journal) + "</span>");
		if (p.year) parts.push(esc(p.year));
		if (p.pmid) parts.push('<a href="https://pubmed.ncbi.nlm.nih.gov/' + encodeURIComponent(p.pmid) + '/" target="_blank" rel="noreferrer">PMID ' + esc(p.pmid) + "</a>");
		var tags = "";
		if (p.inZotero === true) tags += '<span class="tag positive">✓ Zotero</span>';
		if (p.inZotero === false) tags += '<span class="tag negative">✗ Zotero</span>';
		if (p.inPmc) tags += '<span class="tag information">In PMC</span>';
		for (var i = 0; i < p.types.length; i++) tags += '<span class="tag">' + esc(p.types[i]) + "</span>";
		return '<article class="paper"' + (p.pmid ? ' data-paper="' + esc(p.pmid) + '"' : "") + '><div class="title">' + esc(p.title) + '</div><div class="authors">' + esc(authors) +
			'</div><div class="authors">' + parts.join(" · ") + '</div><div class="tags">' + tags + "</div></article>";
	}
	function endText(n, total) { return total === 1 ? "1 paper" : n + " of " + total + " papers"; }

	function renderReview(r) {
		var html = '<a class="back" href="#">← All reviews</a><h2>' + esc(r.topic) + '</h2><div class="meta"><span>' + esc(count(r.paperCount, "paper", "papers")) + "</span>" +
			(day(r.updatedAt) ? "<span>Updated " + esc(day(r.updatedAt)) + "</span>" : "") + '<span class="where" title="' + esc(r.folder) + '">' + esc(r.key) + "</span>" + statusTags(r) + reportControl(r) + "</div>";
		if (r.queries.length) {
			html += "<details><summary>" + esc(count(r.queries.length, "query", "queries")) + "</summary><ul>";
			for (var i = 0; i < r.queries.length; i++) html += "<li><code>" + esc(r.queries[i]) + "</code></li>";
			html += "</ul></details>";
		}
		if (r.papers.kind === "none") return html + '<p class="note">This review has no search_results.json or analysis_object.json to show.</p>';
		if (r.papers.kind === "tooLarge") return html + '<p class="note">This review\\'s papers file is over 64 MiB, so its papers are not in this page.</p>';
		var items = r.papers.items;
		var n = Math.min(shown[r.key] || PAGE, items.length);
		shown[r.key] = n;
		html += '<div id="cards">';
		for (var j = 0; j < n; j++) html += card(items[j]);
		html += '</div><div class="list-end" id="list-end"><span id="end-text">' + esc(endText(n, items.length)) + "</span>" +
			(n < items.length ? '<button type="button" class="action" id="more">Show more</button>' : "") + "</div>";
		return html;
	}

	function more(r) {
		var items = r.papers.items;
		var from = shown[r.key];
		if (from >= items.length) return;
		var to = Math.min(from + PAGE, items.length);
		var html = "";
		for (var i = from; i < to; i++) html += card(items[i]);
		document.getElementById("cards").insertAdjacentHTML("beforeend", html);
		shown[r.key] = to;
		document.getElementById("end-text").textContent = endText(to, items.length);
		if (to >= items.length) { var button = document.getElementById("more"); if (button) button.remove(); }
	}

	function watch(r) {
		if (observer) observer.disconnect();
		observer = undefined;
		var end = document.getElementById("list-end");
		if (!end || typeof IntersectionObserver === "undefined" || r.papers.kind !== "papers") return;
		// The end of the list brings the next page as it comes into view, until every card shows.
		observer = new IntersectionObserver(function (entries) {
			for (var i = 0; i < entries.length; i++) if (entries[i].isIntersecting) { more(r); return; }
		}, { rootMargin: "300px 0px" });
		observer.observe(end);
	}

	var opened = null;
	function render() {
		var r = current();
		if (!r && opened) { pane.innerHTML = renderList(); window.scrollTo(0, listScroll); }
		else if (r) { if (!opened) listScroll = window.scrollY; pane.innerHTML = renderReview(r); window.scrollTo(0, 0); }
		else pane.innerHTML = renderList();
		opened = r;
		if (r) watch(r); else if (observer) observer.disconnect();
		document.title = r ? r.topic + " · Literature" : "Literature reviews";
	}

	pane.addEventListener("click", function (event) {
		if (event.target.closest("#more")) { var r = current(); if (r) more(r); return; }
		var send = event.target.closest('[data-amp-action="send"]');
		if (send && window.amp && typeof window.amp.send === "function") window.amp.send(send.getAttribute("data-amp-message"));
	});
	window.addEventListener("hashchange", render);
	render();
})();
</script>
</body>
</html>
`
