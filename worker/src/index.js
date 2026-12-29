const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, X-Hafiz-App, X-Book-Title, X-Book-Author, X-Book-Level, X-Book-Subject, X-Book-Cards, X-Book-Filename",
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
    },
  });
}

function decodeHeader(request, name, fallback = "") {
  const raw = request.headers.get(name);
  if (!raw) return fallback;
  try {
    return decodeURIComponent(raw).trim().slice(0, 140);
  } catch {
    return raw.trim().slice(0, 140);
  }
}

function sanitizeSlug(input) {
  const ascii = input
    .toLowerCase()
    .replace(/\.hfz$/i, "")
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return ascii || "book";
}

function bytesToBase64(bytes) {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function githubFetch(path, token, options = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "hafiz-library-submit-worker",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(options.headers || {}),
    },
  });

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }

  if (!res.ok) {
    const msg = json?.message || `GitHub API error (${res.status})`;
    throw new Error(`${msg} [${res.status}]`);
  }
  return json;
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);

    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/health")) {
      return jsonResponse({
        ok: true,
        service: "hafiz-library-submit",
        repo: env.GITHUB_REPO || "boudinabentriou/hafiz-library",
      });
    }

    if (request.method !== "POST" || url.pathname !== "/submit") {
      return jsonResponse({ ok: false, error: "Not found" }, 404);
    }

    if (!env.GITHUB_TOKEN) {
      return jsonResponse({ ok: false, error: "Server missing GITHUB_TOKEN" }, 500);
    }

    if (request.headers.get("X-Hafiz-App") !== "hafiz-v1") {
      return jsonResponse({ ok: false, error: "Unauthorized client" }, 403);
    }

    const maxBytes = Number(env.MAX_FILE_BYTES || 10 * 1024 * 1024);
    const buf = await request.arrayBuffer();
    const bytes = new Uint8Array(buf);

    if (bytes.length < 22) {
      return jsonResponse({ ok: false, error: "File is too small to be a valid .hfz archive" }, 400);
    }
    if (bytes.length > maxBytes) {
      return jsonResponse({ ok: false, error: "File exceeds 10 MB limit" }, 413);
    }

    // Verify ZIP magic bytes: PK\x03\x04
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
      return jsonResponse({ ok: false, error: "Invalid .hfz archive format" }, 400);
    }

    const title = decodeHeader(request, "X-Book-Title", "Untitled Book");
    const author = decodeHeader(request, "X-Book-Author", "Community");
    const level = decodeHeader(request, "X-Book-Level", "General");
    const subject = decodeHeader(request, "X-Book-Subject", "General");
    const cards = decodeHeader(request, "X-Book-Cards", "?");
    const rawFileName = decodeHeader(request, "X-Book-Filename", title);

    const repo = env.GITHUB_REPO || "boudinabentriou/hafiz-library";
    const baseBranch = env.GITHUB_BRANCH || "main";
    const stamp = Date.now().toString(36);
    const slug = sanitizeSlug(rawFileName);
    const targetFileName = `${slug}_${stamp}.hfz`;
    const branchName = `submission/${stamp}-${slug}`;
    const sizeKb = (bytes.length / 1024).toFixed(1);

    try {
      // 1. Get latest commit SHA on base branch
      const refData = await githubFetch(
        `/repos/${repo}/git/ref/heads/${baseBranch}`,
        env.GITHUB_TOKEN
      );
      const baseSha = refData.object.sha;

      // 2. Create submission branch
      await githubFetch(`/repos/${repo}/git/refs`, env.GITHUB_TOKEN, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ref: `refs/heads/${branchName}`,
          sha: baseSha,
        }),
      });

      // 3. Upload .hfz file to books/<targetFileName> on the submission branch
      const contentBase64 = bytesToBase64(bytes);
      await githubFetch(
        `/repos/${repo}/contents/books/${targetFileName}`,
        env.GITHUB_TOKEN,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: `Submit book: ${title}`,
            content: contentBase64,
            branch: branchName,
          }),
        }
      );

      // 4. Open Pull Request for admin moderation (Merge = Accept, Close = Reject)
      const prBody = [
        `### New Hafiz Book Submission`,
        ``,
        `| Field | Value |`,
        `| :--- | :--- |`,
        `| **Title** | ${title} |`,
        `| **Author** | ${author || "Community"} |`,
        `| **Level** | ${level || "-"} |`,
        `| **Subject** | ${subject || "-"} |`,
        `| **Cards** | ${cards} |`,
        `| **File** | \`books/${targetFileName}\` (${sizeKb} KB) |`,
        ``,
        `---`,
        `- **To Accept & Publish:** Click **Merge pull request** — GitHub Actions will automatically rebuild \`catalog.json\` and publish this book to Hafiz Online Books.`,
        `- **To Reject:** Click **Close pull request**.`,
      ].join("\n");

      const pr = await githubFetch(`/repos/${repo}/pulls`, env.GITHUB_TOKEN, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: `Book Submission: ${title}`,
          head: branchName,
          base: baseBranch,
          body: prBody,
        }),
      });

      return jsonResponse(
        {
          ok: true,
          prNumber: pr.number,
          prUrl: pr.html_url,
          filename: targetFileName,
        },
        201
      );
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err instanceof Error ? err.message : "Submission failed" },
        500
      );
    }
  },
};
