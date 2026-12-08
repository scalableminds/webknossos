#!/usr/bin/env python3

import subprocess
import os
import re
import sys

TEMPLATE = """### Added
- Added xyz... This is an example. You may delete a section if it would become empty.

### Changed
- Changed xyz... This is an example. You may delete a section if it would become empty.

### Fixed
- Fixed xyz... This is an example. You may delete a section if it would become empty.

### Removed
- Removed xyz... This is an example. You may delete a section if it would become empty.

### Breaking Changes
- This is an example. You may delete a section if it would become empty.

### Migration
- This is an example. You may delete a section if it would become empty.

### Postgres Evolutions
- This is an example. You may delete a section if it would become empty. Use something like this as the format for this entry: [131-more-indices-on-users.sql](schema/evolutions/131-more-indices-on-users.sql)
"""


def get_pr_number_from_gh():
    """The PR of the current branch: mono-<number> for a monorepo PR, <number> for a webknossos PR."""
    try:
        result = subprocess.run(
            ["gh", "pr", "view", "--json", "url", "--jq", ".url"],
            check=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        match = re.search(r"github\.com/scalableminds/(mono|webknossos)/pull/(\d+)", result.stdout)
        if match is None:
            print(f"⚠️  {result.stdout.strip()} is neither a monorepo nor a webknossos pull request.")
            return None
        return f"mono-{match[2]}" if match[1] == "mono" else match[2]
    except FileNotFoundError:
        print(
            "⚠️  GitHub CLI (`gh`) not found. You can install it from https://cli.github.com/"
        )
    except subprocess.CalledProcessError as e:
        if "HTTP 401" in e.stderr or "Bad credentials" in e.stderr:
            print("⚠️  You are not authenticated with GitHub (Run 'gh auth login'). No pull request found.")
        else:
            print("⚠️  No pull request found for the current branch.")
    return None


def main():
    pr_number = get_pr_number_from_gh()
    if not pr_number:
        pr_number = input(
            "Enter the pull request number (mono-<number> for a monorepo PR, <number> for a webknossos PR): "
        ).strip()

    if not re.fullmatch(r"(mono-)?[1-9]\d*", pr_number):
        print("❌ Invalid PR number. Please use mono-<number> or <number>.")
        sys.exit(1)

    output_dir = "unreleased_changes"
    os.makedirs(output_dir, exist_ok=True)

    file_path = os.path.join(output_dir, f"{pr_number}.md")
    if os.path.exists(file_path):
        print(f"❌ File '{file_path}' already exists.")
        sys.exit(1)

    with open(file_path, "w") as f:
        f.write(TEMPLATE)

    print(
        f"✅ Created new file for a changelog entry. Please adapt its content here: {file_path}"
    )


if __name__ == "__main__":
    main()
