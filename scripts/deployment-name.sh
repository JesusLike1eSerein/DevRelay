#!/bin/sh
set -eu
deployment_name() {
 project="$1"; mode="$2"
 case "$project" in ''|*[!0-9]*) echo "Invalid project ID" >&2; return 2;; esac
 case "$mode" in test|production) ;; *) echo "Invalid deployment mode" >&2; return 2;; esac
 printf 'devrelay-%s-%s' "$project" "$mode"
}
