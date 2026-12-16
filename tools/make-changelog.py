import datetime
import os
import re
import sys
import subprocess

VERSION_REGEX = r"[\d]{1,2}\.[\d]{1,2}\.[\d]{0,2}"
GITHUB_REPO = "scalableminds/webknossos"
GITHUB_REPO_URL = f"https://github.com/{GITHUB_REPO}"
MONO_REPO = "scalableminds/mono"
MONO_BRANCH = "origin/master"
# Changelog files are named after their PR: mono-<number>.md for a PR of the private monorepo,
# <number>.md for a PR of the public webknossos repo.
CHANGE_FILE_REGEX = re.compile(r"^(mono-)?([1-9]\d*)\.md$")
# Bare numbers below this are monorepo PRs of a stale branch, named before the mono- prefix.
FIRST_WEBKNOSSOS_PR_NUMBER = 5000
# Label that the monorepo->webknossos sync (copy.bara.sky) adds to every synced commit.
MONO_REV_ID_REGEX = re.compile(r"^Mono-RevId: ([0-9a-f]{40})\s*$", re.MULTILINE)
UNRELEASED_CHANGES_DIR = "unreleased_changes"


def get_current_version():
    if len(sys.argv) < 2:
        sys.exit("Usage: python make-changelog.py <version>, e.g. 22.03.1")
    this_version = sys.argv[1]
    if not re.match(VERSION_REGEX, this_version):
        raise ValueError("The version string should be specified like this: 22.03.1")
    return this_version


def get_today_str():
    today = datetime.date.today()
    return f"{today:%Y-%m-%d}"


def get_last_version_and_index(lines):
    matches = re.finditer(r"^## \[v?(.*)\].*$", "\n".join(lines), re.MULTILINE)
    first_match = next(matches)
    last_version = first_match[1]
    last_release_idx = next(
        i for i, line in enumerate(lines) if line.startswith(first_match[0])
    )
    return last_version, last_release_idx


def git(*args):
    return subprocess.run(
        ["git", *args], check=True, capture_output=True, text=True
    ).stdout


class PublicCommitResolver:
    """Finds the commit in the public webknossos repo that a monorepo PR was synced to."""

    def __init__(self):
        self._mono_commits_by_pr = None
        self._public_commits_by_mono_commit = None

    @staticmethod
    def _ensure_mono_checkout():
        origin_url = subprocess.run(
            ["git", "remote", "get-url", "origin"], capture_output=True, text=True
        ).stdout.strip()
        if not re.search(rf"[:/]{re.escape(MONO_REPO)}(\.git)?/?$", origin_url):
            sys.exit(
                f"Error: Changelog entries for monorepo PRs can only be resolved from a {MONO_REPO} "
                f"checkout whose 'origin' remote points to {MONO_REPO} "
                f"(found origin: '{origin_url or 'none'}'). Please run this script from the monorepo."
            )

    def _load(self):
        self._ensure_mono_checkout()
        print(f"Fetching {MONO_BRANCH} and {GITHUB_REPO_URL} to resolve monorepo PRs...")
        git("fetch", "--quiet", "origin", MONO_BRANCH.split("/", 1)[1])
        # Squash-merged PRs end their subject with "(#<pr number>)", merge commits of PRs
        # start with "Merge pull request #<pr number> from".
        self._mono_commits_by_pr = {}
        for line in git("log", MONO_BRANCH, "--format=%H %s").splitlines():
            sha, subject = line.split(" ", 1)
            match = re.search(r"\(#(\d+)\)$", subject) or re.match(
                r"Merge pull request #(\d+) from ", subject
            )
            if match:
                self._mono_commits_by_pr.setdefault(int(match[1]), sha)

        git("fetch", "--quiet", "--no-tags", GITHUB_REPO_URL, "master")
        public_head = git("rev-parse", "FETCH_HEAD").strip()
        self._public_commits_by_mono_commit = {}
        for entry in git("log", public_head, "--format=%H%n%B%x1e").split("\x1e"):
            entry = entry.strip()
            if not entry:
                continue
            sha, body = entry.split("\n", 1) if "\n" in entry else (entry, "")
            for mono_sha in MONO_REV_ID_REGEX.findall(body):
                self._public_commits_by_mono_commit.setdefault(mono_sha, sha)

    def resolve(self, pr_number):
        if self._mono_commits_by_pr is None:
            self._load()
        mono_sha = self._mono_commits_by_pr.get(pr_number)
        if mono_sha is None:
            return None
        return self._public_commits_by_mono_commit.get(mono_sha)


public_commit_resolver = PublicCommitResolver()


def make_pr_link(pr_number, is_mono_pr):
    if not is_mono_pr:
        return f"[#{pr_number}]({GITHUB_REPO_URL}/pull/{pr_number})"
    # Monorepo PRs are private, so link the synced public commit and (for internal use) the PR.
    mono_link = f"[mono#{pr_number}](https://github.com/{MONO_REPO}/pull/{pr_number})"
    public_sha = public_commit_resolver.resolve(pr_number)
    if public_sha is None:
        print(
            f"Warning: Could not find the public {GITHUB_REPO} commit for mono#{pr_number}. "
            "Is it merged and synced? Please replace the TODO placeholder in the changelog."
        )
        return f"[TODO: public commit for mono#{pr_number}] ({mono_link})"
    return f"[{public_sha[:7]}]({GITHUB_REPO_URL}/commit/{public_sha}) ({mono_link})"


def parse_change_files():
    changelog_sections = {
        "Added": [],
        "Changed": [],
        "Fixed": [],
        "Removed": [],
        "Breaking Changes": [],
    }
    migration_sections = {
        "Migration": [],
        "Postgres Evolutions": [],
    }

    for file_name in sorted(os.listdir(UNRELEASED_CHANGES_DIR)):
        if not file_name.endswith(".md"):
            continue
        match = CHANGE_FILE_REGEX.match(file_name)
        if match is None:
            sys.exit(
                f"Error: Cannot parse the PR number of {UNRELEASED_CHANGES_DIR}/{file_name}. "
                "Please rename it to mono-<number>.md (monorepo PR) or <number>.md (webknossos PR)."
            )
        is_mono_pr = match[1] is not None
        pr_number = int(match[2])
        if not is_mono_pr and pr_number < FIRST_WEBKNOSSOS_PR_NUMBER:
            sys.exit(
                f"Error: {UNRELEASED_CHANGES_DIR}/{file_name} seems to be of a monorepo PR. "
                f"Please rename it to mono-{pr_number}.md."
            )
        with open(os.path.join(UNRELEASED_CHANGES_DIR, file_name)) as f:
            content = f.read()

        fragments = re.split(r"\n### (.+?)\n", "\n" + content, flags=re.MULTILINE)
        section_map = dict(zip(fragments[1::2], fragments[2::2]))

        added_lines = 0

        for section, body in section_map.items():
            if section in changelog_sections:
                for line in body.strip().splitlines():
                    if line.strip() == "-":  # an unfilled entry of the template
                        continue
                    if line.strip().startswith("- "):
                        pr_link = make_pr_link(pr_number, is_mono_pr)
                        if f"/pull/{pr_number})" in line:
                            print(
                                f"Warning: {file_name} already contains a link to its PR."
                            )
                        changelog_sections[section].append(f"{line.strip()} {pr_link}")
                        added_lines += 1
                    else:
                        print(
                            f"Warning: {file_name} contains lines that don't begin with a dash."
                        )
            elif section in migration_sections:
                for line in body.strip().splitlines():
                    if line.strip().startswith("- "):
                        migration_sections[section].append(line.strip())
                        added_lines += 1

        migration_sections["Postgres Evolutions"].sort()

        if added_lines == 0:
            print(
                f"Warning: {file_name} did not contain any changes that could be parsed."
            )

    return changelog_sections, migration_sections


def render_sections(sections_dict):
    output = []
    for section, entries in sections_dict.items():
        if entries:
            if section != "Migration":
                output.append(f"### {section}")
            output.extend(entries)
            output.append("")
        else:
            if section == "Postgres Evolutions":
                output.append(f"### {section}")
                output.append("None.")
                output.append("")
    return output


def update_released_file(
    file_path, version, last_version, last_idx, today_str, new_lines
):
    with open(file_path) as f:
        lines = [l.rstrip() for l in f]

    new_content = (
        lines[:last_idx]
        + [
            f"## [{version}](https://github.com/{GITHUB_REPO}/releases/tag/{version}) - {today_str}",
            f"[Commits](https://github.com/{GITHUB_REPO}/compare/{last_version}...{version})",
            "",
        ]
        + new_lines
        + lines[last_idx:]
    )

    with open(file_path, "wt") as f:
        f.write("\n".join(new_content) + "\n")


def update_changelogs(version, today_str, changelog_sections):
    with open("CHANGELOG.released.md") as f:
        released_lines = [l.rstrip() for l in f]

    last_version, last_idx = get_last_version_and_index(released_lines)
    if last_version == version:
        print(f"Version {version} is already up-to-date.")
        sys.exit(0)

    changelog_content = render_sections(changelog_sections)
    update_released_file(
        "CHANGELOG.released.md",
        version,
        last_version,
        last_idx,
        today_str,
        changelog_content,
    )


def update_migration_guides(version, today_str, migration_sections):
    with open("MIGRATIONS.released.md") as f:
        released_lines = [l.rstrip() for l in f]

    last_version, last_idx = get_last_version_and_index(released_lines)
    if last_version == version:
        print(f"Version {version} is already up-to-date.")
        sys.exit(0)

    migration_content = render_sections(migration_sections)
    update_released_file(
        "MIGRATIONS.released.md",
        version,
        last_version,
        last_idx,
        today_str,
        migration_content,
    )


def git_rm_unreleased_files():
    for file in os.listdir(UNRELEASED_CHANGES_DIR):
        if file.endswith(".md"):
            path = os.path.join(UNRELEASED_CHANGES_DIR, file)
            try:
                subprocess.run(["git", "rm", path], check=True)
            except:
                print(f"Warning: Could not git rm {path}. Was it added to git?")


if __name__ == "__main__":
    print("Preparing release...")
    version = get_current_version()
    today_str = get_today_str()

    changelog_sections, migration_sections = parse_change_files()

    print("Updating changelog files...")
    update_changelogs(version, today_str, changelog_sections)

    print("Updating migration guides...")
    update_migration_guides(version, today_str, migration_sections)

    print("Removing unreleased change files...")
    git_rm_unreleased_files()

    print("Done.\n")
    print(
        "#### Please consider adding a Highlights-section to CHANGELOG.released.md and move noteworthy entries there. ####"
    )
