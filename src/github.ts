import { Octokit } from "@octokit/rest";
import type { Config } from "./config";

export interface PrInfo {
  number: number;
  title: string;
  body: string;
  author: string;
  headSha: string;
  base: string;
  head: string;
  labels: string[];
  files: Array<{ filename: string; additions: number; deletions: number }>;
}

const MAX_ATTEMPTS = 3;

/** Small retry helper: exponential backoff, only for transient failures. */
export async function withRetry<T>(fn: () => Promise<T>, label: string): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const status = (err as { status?: number }).status;
      // Do not retry auth errors or missing resources.
      if (status === 401 || status === 403 || status === 404) throw err;
      if (attempt < MAX_ATTEMPTS) {
        const delay = 500 * 2 ** (attempt - 1);
        console.error(`[github] ${label} failed (attempt ${attempt}), retrying in ${delay}ms`);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }
  throw lastErr;
}

export function parseRepo(repo: string): { owner: string; repo: string } {
  const [owner, name] = repo.split("/");
  if (!owner || !name) throw new Error(`GITHUB_REPO must be "owner/repo", got "${repo}"`);
  return { owner, repo: name };
}

export class GitHubClient {
  private readonly octokit: Octokit;
  private readonly owner: string;
  private readonly repo: string;

  constructor(cfg: Config) {
    if (!cfg.githubToken) throw new Error("GITHUB_TOKEN is not set");
    this.octokit = new Octokit({ auth: cfg.githubToken, request: { timeout: 15000 } });
    const parsed = parseRepo(cfg.repo);
    this.owner = parsed.owner;
    this.repo = parsed.repo;
  }

  get repoFullName(): string {
    return `${this.owner}/${this.repo}`;
  }

  async getPullRequest(number: number): Promise<PrInfo> {
    const { data: pr } = await withRetry(
      () => this.octokit.pulls.get({ owner: this.owner, repo: this.repo, pull_number: number }),
      `get PR #${number}`,
    );
    const { data: files } = await withRetry(
      () =>
        this.octokit.pulls.listFiles({ owner: this.owner, repo: this.repo, pull_number: number, per_page: 100 }),
      `list files PR #${number}`,
    );
    return {
      number: pr.number,
      title: pr.title,
      body: pr.body ?? "",
      author: pr.user?.login ?? "unknown",
      headSha: pr.head.sha,
      base: pr.base.ref,
      head: pr.head.ref,
      labels: pr.labels.map((l) => (typeof l === "string" ? l : l.name ?? "")),
      files: files.map((f) => ({ filename: f.filename, additions: f.additions, deletions: f.deletions })),
    };
  }

  async listOpenPullRequests(): Promise<Array<{ number: number; headSha: string; updatedAt: string }>> {
    const { data } = await withRetry(
      () => this.octokit.pulls.list({ owner: this.owner, repo: this.repo, state: "open", per_page: 50 }),
      "list open PRs",
    );
    return data.map((pr) => ({ number: pr.number, headSha: pr.head.sha, updatedAt: pr.updated_at }));
  }

  async addLabels(number: number, labels: string[]): Promise<void> {
    if (labels.length === 0) return;
    await withRetry(
      () => this.octokit.issues.addLabels({ owner: this.owner, repo: this.repo, issue_number: number, labels }),
      `add labels PR #${number}`,
    );
  }

  async postComment(number: number, body: string): Promise<number> {
    const { data } = await withRetry(
      () => this.octokit.issues.createComment({ owner: this.owner, repo: this.repo, issue_number: number, body }),
      `comment PR #${number}`,
    );
    return data.id;
  }

  /** How many comments has this agent already posted on the PR? (dedupe + cap). */
  async countOwnComments(number: number): Promise<number> {
    const { data } = await withRetry(
      () => this.octokit.issues.listComments({ owner: this.owner, repo: this.repo, issue_number: number, per_page: 100 }),
      `list comments PR #${number}`,
    );
    return data.filter((c) => (c.body ?? "").includes("<!-- pr-oncall-agent -->")).length;
  }

  /** Fetch the unified diff of a PR (for inline review). Returns "" on an empty diff. */
  async getDiff(number: number): Promise<string> {
    const { data } = await withRetry(
      () =>
        this.octokit.request("GET /repos/{owner}/{repo}/pulls/{pull_number}", {
          owner: this.owner,
          repo: this.repo,
          pull_number: number,
          headers: { accept: "application/vnd.github.diff" },
        }),
      `get diff PR #${number}`,
    );
    return typeof data === "string" ? data : "";
  }

  /** Post one inline review comment on a changed line (new-file line number). */
  async postReviewComment(
    number: number,
    commitId: string,
    path: string,
    line: number,
    body: string,
  ): Promise<number> {
    const { data } = await withRetry(
      () =>
        this.octokit.pulls.createReviewComment({
          owner: this.owner,
          repo: this.repo,
          pull_number: number,
          commit_id: commitId,
          path,
          line,
          side: "RIGHT",
          body,
        }),
      `review comment PR #${number} ${path}:${line}`,
    );
    return data.id;
  }

  /** List check runs for a commit SHA (CI status). */
  async listCheckRunsForRef(sha: string): Promise<CheckRunSummary[]> {
    const { data } = await withRetry(
      () => this.octokit.checks.listForRef({ owner: this.owner, repo: this.repo, ref: sha }),
      `list check runs ${sha}`,
    );
    return data.check_runs.map((c) => ({
      id: c.id,
      name: c.name,
      conclusion: c.conclusion,
      headSha: c.head_sha,
      htmlUrl: c.html_url ?? "",
    }));
  }

  /** Fetch one check run with its output summary/text (CI log source). */
  async getCheckRun(id: number): Promise<CheckRunDetail> {
    const { data } = await withRetry(
      () => this.octokit.checks.get({ owner: this.owner, repo: this.repo, check_run_id: id }),
      `get check run ${id}`,
    );
    return {
      id: data.id,
      name: data.name,
      conclusion: data.conclusion,
      headSha: data.head_sha,
      htmlUrl: data.html_url ?? "",
      outputSummary: data.output?.summary ?? "",
      outputText: data.output?.text ?? "",
    };
  }

  /** PR numbers associated with a commit (check_run -> PR mapping). */
  async listPullRequestsForCommit(sha: string): Promise<number[]> {
    const { data } = await withRetry(
      () =>
        this.octokit.repos.listPullRequestsAssociatedWithCommit({
          owner: this.owner,
          repo: this.repo,
          commit_sha: sha,
        }),
      `list PRs for commit ${sha}`,
    );
    return data.map((pr) => pr.number);
  }
}

export interface CheckRunSummary {
  id: number;
  name: string;
  conclusion: string | null;
  headSha: string;
  htmlUrl: string;
}

export interface CheckRunDetail extends CheckRunSummary {
  outputSummary: string;
  outputText: string;
}
