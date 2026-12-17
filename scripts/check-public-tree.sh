#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# Checks that an exported tree holds nothing private (ADR 0002), and fails if it
# cannot tell:
# - no private path: each `export-ignore` line of the commit's .gitattributes,
#   read as committed (not through Git's attribute lookup, which `git archive`
#   also uses), names a path that must be absent;
# - no operator value: the fixed strings, one per line, in the file
#   OSS_EXPORT_DENYLIST names, matched without regard to case in file contents,
#   file names, and link targets. The file is kept outside the repository, so
#   the values are never committed, and findings print only where they are;
# - no `export-subst`, which would write commit details into the tree;
# - no email address outside reserved and known test domains, and no AWS ARN
#   with an account other than the documentation examples.
# Run it in the repository the tree was exported from.
set -eu

dir=${1:?usage: check-public-tree.sh <exported tree> [<commit>]}
commit=${2:-HEAD}
denylist=${OSS_EXPORT_DENYLIST:?set OSS_EXPORT_DENYLIST to the file of operator values to refuse}
sha=$(git rev-parse --verify "$commit^{commit}")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
status=0

# Runs grep with its arguments; answers whether it matched, and stops on an error.
found() {
  rc=0
  grep "$@" || rc=$?
  [ "$rc" -le 1 ] || { echo "check-public-tree: grep failed ($rc)" >&2; exit 2; }
  [ "$rc" -eq 0 ]
}

git show "$sha:.gitattributes" > "$work/attributes"
grep -E '(^|[[:space:]])export-ignore([[:space:]]|$)' "$work/attributes" | awk '{ print $1 }' > "$work/private" || true
if grep -q -E '(^|[[:space:]])export-subst([[:space:]]|$)' "$work/attributes"; then
  echo "check-public-tree: export-subst would write commit details into the tree" >&2
  exit 1
fi
if [ ! -s "$work/private" ]; then
  echo "check-public-tree: the commit's .gitattributes marks no private path" >&2
  exit 1
fi
while IFS= read -r pattern; do
  case $pattern in
    /*/\*\*) continue ;;
    /*[*?[]*) echo "check-public-tree: unsupported private path pattern $pattern" >&2; exit 1 ;;
    /*) path=${pattern#/} ;;
    *) echo "check-public-tree: private path pattern $pattern is not anchored at the root" >&2; exit 1 ;;
  esac
  if [ -e "$dir/$path" ] || [ -L "$dir/$path" ]; then
    echo "private path: $path" >&2
    status=1
  fi
done < "$work/private"

# One value a line; carriage returns and surrounding blanks are not part of it.
tr -d '\r' < "$denylist" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' |
  grep -v -e '^#' -e '^$' > "$work/denylist" || true
if [ ! -s "$work/denylist" ]; then
  echo "check-public-tree: $denylist lists no operator values" >&2
  exit 1
fi
if found -r -n -i -F -f "$work/denylist" "$dir" > "$work/hits"; then
  cut -d: -f1,2 "$work/hits" >&2
  echo "check-public-tree: operator values (OSS_EXPORT_DENYLIST) in the files above" >&2
  status=1
fi
(cd "$dir" && find . | sed 's|^\./||' && find . -type l -exec readlink {} \;) > "$work/names"
if found -n -i -F -f "$work/denylist" "$work/names" > "$work/hits"; then
  cut -d: -f1 "$work/hits" | sed 's/^/file name or link target, line /' >&2
  echo "check-public-tree: operator values (OSS_EXPORT_DENYLIST) in file names or link targets" >&2
  status=1
fi

# Reserved names (RFC 2606, RFC 6761) and the third-party addresses tests use on
# purpose: the SES mailbox simulator and disposable-mail domains; and GitHub's
# noreply addresses, the only identity a sync commit carries.
allowed='@([a-z0-9.-]+\.)?(example|test|invalid|localhost|example\.(com|net|org|co\.uk|uk)|simulator\.amazonses\.com|mailinator\.com|notmailinator\.com|yopmail\.com|dynv6\.net|y\.io|users\.noreply\.github\.com)$'
found -r -n -I -o -E '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}' "$dir" > "$work/emails" || true
if found -v -i -E "$allowed" "$work/emails" >&2; then
  echo "check-public-tree: email addresses outside reserved or test domains found above" >&2
  status=1
fi

found -r -n -I -o -E 'arn:aws[a-z-]*:[a-z0-9*-]*:[a-z0-9*-]*:[0-9]{12}:' "$dir" > "$work/arns" || true
if found -v -E ':(123456789012|210987654321):$' "$work/arns" >&2; then
  echo "check-public-tree: AWS account IDs found above" >&2
  status=1
fi

exit "$status"
