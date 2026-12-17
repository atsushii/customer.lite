// SPDX-License-Identifier: AGPL-3.0-only
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Publishing the image (ADR 0079, amendment of 2026-12-12): the release workflow, read as text,
// and the script that names a release's tags. The workflow runs only in the public repository,
// on a SemVer tag, with the job token alone.

const path = (file: string) => fileURLToPath(new URL(`../../../${file}`, import.meta.url));
const workflow = readFileSync(path(".github/workflows/release-image.yml"), "utf8");
const TAGS_SCRIPT = path("scripts/release-image-tags.sh");

/** The lines of one job's block in the workflow. */
function job(name: string): string {
  const lines = workflow.split("\n");
  const start = lines.indexOf(`  ${name}:`);
  expect(start, name).toBeGreaterThan(-1);
  const end = lines.findIndex((line, i) => i > start && /^ {0,2}\S/.test(line));
  return lines.slice(start + 1, end === -1 ? undefined : end).join("\n");
}

const jobNames = () => {
  const jobs = workflow.slice(workflow.indexOf("\njobs:\n"));
  return [...jobs.matchAll(/^ {2}([a-z][a-z0-9-]*):$/gm)].map((m) => m[1]!);
};

describe(".github/workflows/release-image.yml", () => {
  it("runs on a pushed SemVer tag and on nothing else", () => {
    const on = workflow.slice(workflow.indexOf("\non:\n"), workflow.indexOf("\npermissions:"));
    expect(on).toBe('\non:\n  push:\n    tags:\n      - "v*.*.*"\n');
  });

  it("runs every job only in the public repository, never in a private one", () => {
    expect(jobNames().length).toBeGreaterThan(0);
    for (const name of jobNames()) {
      // Expressions compare strings without regard to case, so the name alone also matches a
      // private repository that differs only in case; the private flag holds whatever the name.
      expect(job(name), name).toContain(
        "if: github.repository == 'atsushii/customer.lite' && !github.event.repository.private",
      );
    }
  });

  it("grants nothing at the top: only publish writes packages, and only tag also signs", () => {
    expect(workflow).toMatch(/^permissions: \{\}$/m);
    const writes = [...workflow.matchAll(/^\s+([a-z-]+): write(?:-all)?\s*(?:#.*)?$/gm)].map(
      (m) => m[1],
    );
    expect(writes.sort()).toEqual(["id-token", "packages", "packages"]);
    expect(workflow).not.toMatch(/write-all|read-all/);
    expect(job("publish")).toContain("      packages: write");
    expect(job("publish")).not.toContain("id-token");
    expect(job("tag")).toContain("      packages: write");
    expect(job("tag")).toContain("      id-token: write");
  });

  it("names no secret but the job token, and no variable", () => {
    const secrets = [...workflow.matchAll(/secrets\.([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]);
    expect(secrets.length).toBeGreaterThan(0);
    expect(new Set(secrets)).toEqual(new Set(["GITHUB_TOKEN"]));
    expect(workflow).not.toMatch(/\bvars\./);
    expect(workflow).not.toMatch(/secrets: inherit/);
    expect(workflow).not.toMatch(/\bcloud\//);
  });

  it("pins every action by commit SHA", () => {
    const uses = [...workflow.matchAll(/^\s+(?:- )?uses: (\S+)/gm)].map((m) => m[1]!);
    expect(uses.length).toBeGreaterThan(0);
    for (const action of uses) {
      if (action.startsWith("./")) continue;
      expect(action).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
    }
  });

  it("checks the tag first, and publishes only after CI's checks pass on the tagged commit", () => {
    const release = job("release");
    expect(release).toContain(
      'git tag --list --merged origin/main | sh scripts/release-image-tags.sh "$GITHUB_REF_NAME"',
    );
    expect(release).toContain('git merge-base --is-ancestor "$GITHUB_SHA" origin/main');
    expect(release).toContain("fetch-depth: 0");
    expect(job("checks")).toContain("needs: release");
    expect(job("checks")).toContain("uses: ./.github/workflows/ci.yml");
    expect(job("publish")).toContain("needs: [release, checks]");
  });

  it("checks out without keeping the token", () => {
    const checkouts = workflow.split("uses: actions/checkout@").slice(1);
    expect(checkouts.length).toBe(3);
    for (const checkout of checkouts)
      expect(checkout).toMatch(/^\S+[^\n]*\n\s+with:\n\s+persist-credentials: false\n/);
  });

  it("pushes the image by digest alone, starts it on each platform, then signs it before any tag", () => {
    const publish = job("publish");
    expect(publish).toContain(
      "outputs: type=image,name=${{ env.IMAGE }},push-by-digest=true,name-canonical=true,push=true",
    );
    expect(publish).not.toMatch(/^\s+tags:/m);
    expect(publish).toContain("for platform in linux/amd64 linux/arm64; do");
    expect(publish).toContain('docker run --rm --platform "$platform" "$IMAGE@$DIGEST"');
    expect(publish).toContain("digest: ${{ steps.build.outputs.digest }}");
    const tag = job("tag");
    expect(tag).toContain("needs: publish");
    expect(tag).toContain("DIGEST: ${{ needs.publish.outputs.digest }}");
    const signing = tag.indexOf('cosign sign --yes "$IMAGE@$DIGEST"');
    const tagging = tag.indexOf(
      'docker buildx imagetools create --tag "$IMAGE:$tag" "$IMAGE@$DIGEST"',
    );
    expect(signing).toBeGreaterThan(-1);
    expect(tagging).toBeGreaterThan(signing);
  });

  it("names the tags from every tag right before tagging, and checks each names the signed digest", () => {
    const tag = job("tag");
    expect(tag).toContain("fetch-depth: 0");
    const naming = tag.indexOf(
      'git tag --list --merged origin/main | sh scripts/release-image-tags.sh "$GITHUB_REF_NAME"',
    );
    expect(naming).toBeGreaterThan(tag.indexOf("cosign sign"));
    expect(naming).toBeLessThan(tag.indexOf("imagetools create"));
    expect(tag).toContain('docker buildx imagetools inspect "$IMAGE:$tag"');
    // A version already tagged with another digest is never moved, and that is checked before signing.
    const kept = tag.indexOf("a version is never moved");
    expect(kept).toBeGreaterThan(-1);
    expect(kept).toBeLessThan(tag.indexOf("cosign sign"));
    // Only a missing tag lets it go on: any other error from the registry stops the release.
    expect(tag).toContain(
      'elif ! grep -q -i -E "not found|manifest unknown" "$RUNNER_TEMP/tagged"; then',
    );
  });

  it("publishes one release at a time, cancelling none in progress", () => {
    expect(workflow).toContain(
      "concurrency:\n  group: release-image\n  cancel-in-progress: false\n",
    );
  });

  it("builds from nothing cached, with QEMU's and BuildKit's images pinned by digest", () => {
    const publish = job("publish");
    expect(publish).toContain("cache-image: false");
    expect(publish).toContain("cache-binary: false");
    expect(publish).toContain("package-manager-cache: false");
    expect(publish).not.toMatch(/cache-from|cache-to/);
    expect(publish).toMatch(/image: docker\.io\/tonistiigi\/binfmt:[\w.-]+@sha256:[0-9a-f]{64}\n/);
    expect(publish).toMatch(
      /driver-opts: image=docker\.io\/moby\/buildkit:[\w.-]+@sha256:[0-9a-f]{64}\n/,
    );
    expect(publish).toMatch(/version: v\d+\.\d+\.\d+\n/);
  });

  it("builds from the public tree, for amd64 and arm64, and pushes to ghcr.io/atsushii/customer.lite", () => {
    const publish = job("publish");
    expect(publish).toContain('sh scripts/copy-public-tree.sh "$RUNNER_TEMP/public"');
    expect(publish).toContain('cmp pnpm-lock.yaml "$RUNNER_TEMP/public/pnpm-lock.yaml"');
    expect(publish).toContain("context: ${{ runner.temp }}/public");
    expect(publish).toContain("file: ${{ runner.temp }}/public/apps/node/Dockerfile");
    expect(publish).toContain("platforms: linux/amd64,linux/arm64");
    expect(publish).toContain("IMAGE: ghcr.io/atsushii/customer.lite");
    expect(job("tag")).toContain("IMAGE: ghcr.io/atsushii/customer.lite");
  });

  it("labels the version, with provenance and an SBOM", () => {
    const publish = job("publish");
    expect(publish).toContain('echo "version=${GITHUB_REF_NAME#v}"');
    expect(publish).toContain(
      "org.opencontainers.image.version=${{ steps.version.outputs.version }}",
    );
    expect(publish).toContain("provenance: mode=max");
    expect(publish).toContain("sbom: true");
  });

  it("runs every job of CI's workflow on a tag push, so the checks gate cannot skip itself", () => {
    // A job that a called workflow skips counts as passed for its caller.
    const ci = readFileSync(path(".github/workflows/ci.yml"), "utf8");
    expect(ci).toMatch(/^ {2}workflow_call:$/m);
    const jobs = [
      ...ci.slice(ci.indexOf("\njobs:\n")).matchAll(/^ {2}([a-z-]+):\n((?: {4}.*\n|\n)+)/gm),
    ];
    expect(jobs.map((m) => m[1])).toEqual(["check", "node", "oss-build"]);
    for (const [, name, block] of jobs) {
      const condition = block!.slice(block!.indexOf("if:"), block!.indexOf("runs-on:"));
      expect(condition, name).toMatch(
        /github\.event_name != 'push' \|\| github\.ref != 'refs\/heads\/release'/,
      );
      expect(condition, name).not.toMatch(
        /refs\/tags|startsWith|github\.ref ==|event_name == 'push'/,
      );
    }
  });

  it("is public: not a private path", () => {
    expect(readFileSync(path(".gitattributes"), "utf8")).not.toContain("release-image");
  });
});

/** The tags scripts/release-image-tags.sh names for `tag`, given the repository's tags. */
function tagsFor(tag: string, existing: string[]): { tags: string[] } | { refused: string } {
  try {
    const out = execFileSync("sh", [TAGS_SCRIPT, tag], {
      input: existing.join("\n") + "\n",
      stdio: "pipe",
      encoding: "utf8",
    });
    return { tags: out.trim().split("\n") };
  } catch (error) {
    return { refused: String((error as { stderr?: unknown }).stderr) };
  }
}

describe("scripts/release-image-tags.sh", () => {
  it("names X.Y.Z, X.Y, and latest for the highest release", () => {
    expect(tagsFor("v1.2.3", ["v1.0.0", "v1.2.2", "v1.2.3"])).toEqual({
      tags: ["1.2.3", "1.2", "latest"],
    });
  });

  it("names the first release latest", () => {
    expect(tagsFor("v0.1.0", ["v0.1.0"])).toEqual({ tags: ["0.1.0", "0.1", "latest"] });
  });

  it("leaves latest where it is for a fix to an older line", () => {
    expect(tagsFor("v1.0.5", ["v1.0.4", "v1.0.5", "v1.1.0"])).toEqual({ tags: ["1.0.5", "1.0"] });
  });

  it("leaves X.Y and latest where they are for a release older than its own line's highest", () => {
    // Publishing v1.0.5 after v1.0.6 (a late or re-run release) moves no shared tag back.
    expect(tagsFor("v1.0.5", ["v1.0.5", "v1.0.6"])).toEqual({ tags: ["1.0.5"] });
    expect(tagsFor("v1.0.5", ["v1.0.5", "v1.0.6", "v1.1.0"])).toEqual({ tags: ["1.0.5"] });
  });

  it("compares versions by number, not as text", () => {
    expect(tagsFor("v1.10.0", ["v1.9.0", "v1.10.0"])).toEqual({
      tags: ["1.10.0", "1.10", "latest"],
    });
    expect(tagsFor("v1.2.9", ["v1.2.9", "v1.2.10"])).toEqual({ tags: ["1.2.9"] });
  });

  it("ignores pre-releases and other tags when it finds the highest release", () => {
    expect(tagsFor("v1.2.3", ["v1.2.3", "v2.0.0-rc.1", "vnext", "nightly"])).toEqual({
      tags: ["1.2.3", "1.2", "latest"],
    });
  });

  it.each(["v1.2.3-rc.1", "v1.2.3+build.1", "v01.2.3", "v1.2", "1.2.3", "v1.2.3.4", "release"])(
    "refuses %s: only a release tag vX.Y.Z publishes",
    (tag) => {
      const result = tagsFor(tag, [tag]);
      expect(result).toEqual({ refused: expect.stringContaining("not a release tag") });
    },
  );
});
