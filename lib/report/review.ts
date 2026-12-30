/**
 * A review is a folder, literature_review/<name>/, with the report files in outputs/ and a
 * review.json that says what the review is and whether its report is online as an Amp artifact.
 * The format is pi-cite's (schema_version 1), so its Pi Roam Literature pane reads these folders
 * too. The plugin never publishes: the agent publishes with the artifact tool, then records the
 * result here.
 */
import type { Dirent } from "node:fs"
import { readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { basename, dirname, join, relative, resolve } from "node:path"

import { booleanParam, resolvePath, stringParam } from "../shared.ts"

export const REVIEW_FOLDER = "literature_review"

/** 3 to 7 words of lowercase letters and digits, joined by underscores. */
const REVIEW_NAME = /^[a-z0-9]+(_[a-z0-9]+){2,6}$/

export function checkReviewName(name: string): void {
	if (name.length > 80 || !REVIEW_NAME.test(name)) {
		throw new Error(
			"review_name must be 3 to 7 words of lowercase letters and digits joined by underscores, " +
				`such as nlrp3_inhibition_alzheimers_mouse_models (got "${name}")`,
		)
	}
}

export type ArtifactStatus = "pending" | "online" | "failed"

/** Where the report is online. "pending": not published, or changed since. The id of an earlier publish is kept, so the next one is a new version. */
export type ReviewArtifact = {
	status: ArtifactStatus
	id?: string
	url?: string
	version?: number
	uploaded_at?: string
	expires_at?: string
	error?: string
}

export type Review = {
	schema_version: 1
	name: string
	topic: string
	queries: string[]
	paper_count: number
	/** Paths relative to the review folder. */
	files: string[]
	created_at: string
	updated_at: string
	artifact: ReviewArtifact
}

/** The stored status, plus "expired": online, but past expires_at. */
export type ReviewStatus = ArtifactStatus | "expired"

/** A review with where it lives and its status now. `base_dir` holds its literature_review folder; `where` is that folder relative to the folder searched ("" for the folder itself). */
export type ReviewEntry = { folder: string; base_dir: string; where: string; status: ReviewStatus; review: Review }

export function reviewStatus(review: Review, now = new Date()): ReviewStatus {
	const { status, expires_at } = review.artifact
	return status === "online" && expires_at !== undefined && Date.parse(expires_at) <= now.getTime() ? "expired" : status
}

export function reviewFolder(baseDir: string, name: string): string {
	checkReviewName(name)
	return join(baseDir, REVIEW_FOLDER, name)
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value)
const isStrings = (value: unknown) => Array.isArray(value) && value.every((item) => typeof item === "string")
const optional = (value: unknown, check: (value: unknown) => boolean) => value === undefined || check(value)
const isString = (value: unknown) => typeof value === "string"

/** Why `value` is not a review.json, or undefined when it is one. */
function reviewProblem(value: unknown): string | undefined {
	if (!isRecord(value)) return "/: not an object"
	if (value.schema_version !== 1) return "/schema_version: must be 1"
	for (const key of ["name", "topic", "created_at", "updated_at"]) {
		if (typeof value[key] !== "string") return `/${key}: must be a string`
	}
	if (!isStrings(value.queries)) return "/queries: must be an array of strings"
	if (!isStrings(value.files)) return "/files: must be an array of strings"
	if (!Number.isInteger(value.paper_count) || (value.paper_count as number) < 0) return "/paper_count: must be an integer of at least 0"
	const artifact = value.artifact
	if (!isRecord(artifact)) return "/artifact: must be an object"
	if (!["pending", "online", "failed"].includes(artifact.status as string)) return "/artifact/status: must be pending, online or failed"
	for (const key of ["id", "url", "uploaded_at", "expires_at", "error"]) {
		if (!optional(artifact[key], isString)) return `/artifact/${key}: must be a string`
	}
	if (!optional(artifact.version, (version) => Number.isInteger(version) && (version as number) >= 1)) {
		return "/artifact/version: must be an integer of at least 1"
	}
	return undefined
}

export async function readReview(folder: string): Promise<Review | undefined> {
	const path = join(folder, "review.json")
	let text: string
	try {
		text = await readFile(path, "utf8")
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code
		if (code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR") return undefined
		throw error
	}
	let review: unknown
	try {
		review = JSON.parse(text)
	} catch {
		throw new Error(`${path} is not valid JSON`)
	}
	const problem = reviewProblem(review)
	if (problem) throw new Error(`${path} is not a valid review.json (${problem})`)
	return review as Review
}

/** review.json is the source of truth; .INFO only tells someone browsing the folder that the report is not online. */
async function saveReview(folder: string, review: Review, now: Date): Promise<ReviewEntry> {
	const status = reviewStatus(review, now)
	// Written aside and renamed, so a reader never sees half a file.
	const path = join(folder, "review.json")
	await writeFile(`${path}.tmp`, JSON.stringify(review, null, 2) + "\n", "utf8")
	await rename(`${path}.tmp`, path)
	const info = join(folder, ".INFO")
	if (status === "online") {
		await rm(info, { force: true })
	} else {
		const error = review.artifact.error ? ` (${review.artifact.error})` : ""
		await writeFile(
			info,
			`Amp artifact not online: ${status}${error}.\nThe report in outputs/ is complete and local. Publish it, then record the result with literature_review_record.\n`,
			"utf8",
		)
	}
	const baseDir = dirname(dirname(folder))
	return { folder, base_dir: baseDir, where: "", status, review }
}

/** A review folder to write to, and the review already in it, if any. Opening writes nothing, so a bad name or manifest stops a report before its files. */
export type OpenReview = { name: string; folder: string; earlier: Review | undefined }

export async function openReview(baseDir: string, name: string): Promise<OpenReview> {
	const folder = reviewFolder(baseDir, name)
	return { name, folder, earlier: await readReview(folder) }
}

export type SavedReport = Pick<Review, "topic" | "queries" | "paper_count" | "files">

/** Called after the report files are written. A new report makes the published one out of date, so the artifact goes back to pending. */
export async function saveReport({ name, folder, earlier }: OpenReview, report: SavedReport, now = new Date()): Promise<ReviewEntry> {
	const timestamp = now.toISOString()
	const { error: _error, ...artifact } = earlier?.artifact ?? { status: "pending" }
	return saveReview(
		folder,
		{
			schema_version: 1,
			name,
			...report,
			created_at: earlier?.created_at ?? timestamp,
			updated_at: timestamp,
			artifact: { ...artifact, status: "pending" },
		},
		now,
	)
}

export type ArtifactOutcome =
	| { status: "online"; id: string; url: string; version: number; expires_at?: string }
	| { status: "failed"; error: string }

export async function recordArtifact(baseDir: string, name: string, outcome: ArtifactOutcome, now = new Date()): Promise<ReviewEntry> {
	const folder = reviewFolder(baseDir, name)
	const review = await readReview(folder)
	if (!review) throw new Error(`No review named ${name} in ${join(baseDir, REVIEW_FOLDER)}: write it with cite_report first`)
	const artifact: ReviewArtifact =
		outcome.status === "online"
			? {
					status: "online",
					id: outcome.id,
					url: outcome.url,
					version: outcome.version,
					uploaded_at: now.toISOString(),
					...(outcome.expires_at ? { expires_at: outcome.expires_at } : {}),
				}
			: { ...review.artifact, status: "failed", error: outcome.error }
	return saveReview(folder, { ...review, artifact }, now)
}

// --- Finding reviews below a folder ------------------------------------------------------------

/** The bounds of the walk: how deep and how many folders. Past either, the result is `partial`. */
export const WALK = { depth: 8, folders: 5_000 } as const

/** Folders never walked into: tools' and environments' own, which hold no reviews but many folders. Hidden folders are skipped too. */
export const SKIPPED: readonly string[] = [
	"node_modules",
	"__pycache__",
	"site-packages",
	"venv",
	"renv",
	"dist",
	"build",
	"target",
	"Library",
]

async function subfolders(folder: string): Promise<string[]> {
	const entries = await readdir(folder, { withFileTypes: true }).catch((): Dirent[] => [])
	return entries.filter((entry) => entry.isDirectory()).map((entry) => join(folder, entry.name))
}

async function isFile(path: string): Promise<boolean> {
	return (await stat(path).catch(() => undefined))?.isFile() ?? false
}

/**
 * The review folders at or below `root`: the folder itself when it is a review, the reviews of a
 * literature_review folder, or every literature_review/<name>/ a walk of its folders finds. The
 * walk follows no symbolic links and skips hidden folders and `SKIPPED`.
 */
export async function reviewFolders(root: string): Promise<{ folders: string[]; partial: boolean }> {
	if (await isFile(join(root, "review.json"))) return { folders: [root], partial: false }
	if (basename(root) === REVIEW_FOLDER) return { folders: await subfolders(root), partial: false }
	const found: string[] = []
	let level = [root]
	let listed = 0
	let partial = false
	for (let depth = 0; level.length > 0; depth++) {
		if (depth > WALK.depth) {
			partial = true
			break
		}
		const room = WALK.folders - listed
		if (level.length > room) {
			partial = true
			level = level.slice(0, room)
		}
		if (level.length === 0) break
		listed += level.length
		const next: string[] = []
		for (const folder of level) {
			const entries = await readdir(folder, { withFileTypes: true }).catch((): Dirent[] => [])
			for (const entry of entries) {
				if (!entry.isDirectory() || entry.name.startsWith(".") || SKIPPED.includes(entry.name)) continue
				const path = join(folder, entry.name)
				if (entry.name === REVIEW_FOLDER) found.push(...(await subfolders(path)))
				else next.push(path)
			}
		}
		level = next
	}
	return { folders: found, partial }
}

/**
 * Every review at or below `root`, newest first. A folder without review.json is not a review; a
 * review.json that cannot be read is reported in `problems`, not hidden.
 */
export async function findReviews(
	root: string,
	now = new Date(),
): Promise<{ reviews: ReviewEntry[]; problems: string[]; partial: boolean }> {
	root = resolve(root)
	const { folders, partial } = await reviewFolders(root)
	const reviews: ReviewEntry[] = []
	const problems: string[] = []
	for (const folder of folders) {
		try {
			const review = await readReview(folder)
			if (!review) continue
			const baseDir = dirname(dirname(folder))
			const where = folder === root || dirname(folder) === root ? "" : relative(root, baseDir)
			reviews.push({ folder, base_dir: baseDir, where, status: reviewStatus(review, now), review })
		} catch (error) {
			problems.push(error instanceof Error ? error.message : String(error))
		}
	}
	reviews.sort((a, b) => b.review.updated_at.localeCompare(a.review.updated_at) || a.folder.localeCompare(b.folder))
	return { reviews, problems, partial }
}

// --- The literature_reviews and literature_review_record tools ---------------------------------

export async function listLiteratureReviews(input: Record<string, unknown>, workspaceRoot: string) {
	const root = resolvePath(workspaceRoot, stringParam(input, "base_dir") ?? ".")
	const unsynced = booleanParam(input, "unsynced") ?? false
	const { reviews, problems, partial } = await findReviews(root)
	return {
		tool: "literature_reviews" as const,
		folder: root,
		reviews: unsynced ? reviews.filter(({ status }) => status !== "online") : reviews,
		problems,
		partial,
	}
}

export async function recordLiteratureReview(input: Record<string, unknown>, workspaceRoot: string) {
	const name = stringParam(input, "review_name", true)!
	const baseDir = resolvePath(workspaceRoot, stringParam(input, "base_dir") ?? ".")
	const status = input.status
	const expiresAt = stringParam(input, "expires_at")
	if (expiresAt !== undefined && Number.isNaN(Date.parse(expiresAt))) {
		throw new Error(`expires_at must be a date such as 2027-03-24T21:27:43Z (got "${expiresAt}")`)
	}
	let outcome: ArtifactOutcome
	if (status === "failed") {
		const error = stringParam(input, "error")
		if (!error) throw new Error("Give error when status is failed")
		outcome = { status, error }
	} else if (status === "online") {
		const id = stringParam(input, "artifact_id")
		const url = stringParam(input, "artifact_url")
		const version = input.version
		if (!id || !url || !Number.isInteger(version) || (version as number) < 1) {
			throw new Error("Give artifact_id, artifact_url and version (an integer of at least 1) when status is online")
		}
		outcome = { status, id, url, version: version as number, ...(expiresAt ? { expires_at: expiresAt } : {}) }
	} else {
		throw new Error("status must be online or failed")
	}
	return { tool: "literature_review_record" as const, review: await recordArtifact(baseDir, name, outcome) }
}
