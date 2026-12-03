#!/usr/bin/env bash
set -euo pipefail

# cleanup_worktree.sh - Tear down a worktree, including its devstack containers and volumes,
# and delete its branch when main already holds its commits.
#
# Usage: ./scripts/cleanup_worktree.sh [worktree_name_or_path]
#
# The worktree can be any git worktree of this repository: one from create_worktree.sh,
# or an agent worktree under .claude/worktrees. If none is given, lists the worktrees.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEVSTACK_CLI="$SCRIPT_DIR/../apps/devstack/src/cli.ts"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# Function to list worktrees
list_worktrees() {
    echo -e "${YELLOW}Available worktrees:${NC}"
    # The first entry is the main checkout, which this script never removes.
    git worktree list | tail -n +2 | grep . || {
        echo "No worktrees found"
        return 1
    }
}

# Prints "path<TAB>branch" for the worktree whose path or directory name matches; branch is empty when detached.
find_worktree() {
    local wanted="$1"
    git worktree list --porcelain | awk -v wanted="$wanted" '
        /^worktree / { path = substr($0, 10); branch = ""; n = split(path, parts, "/") }
        /^branch refs\/heads\// { branch = substr($0, 19) }
        /^$/ { if (path != "" && (path == wanted || parts[n] == wanted)) { print path "\t" branch; found = 1; exit } path = "" }
        END { if (!found && path != "" && (path == wanted || parts[n] == wanted)) print path "\t" branch }
    ' | sed -n 1p
}

# Function to clean up a specific worktree
cleanup_worktree() {
    local wanted="${1%/}"
    local match worktree_path branch_name
    match="$(find_worktree "$wanted")"
    if [ -z "$match" ] && [ -d "$wanted" ]; then
        match="$(find_worktree "$(cd "$wanted" && pwd -P)")"
    fi
    worktree_path="${match%%$'\t'*}"
    branch_name="${match#*$'\t'}"

    if [ -z "$match" ] || [ "$worktree_path" = "$(git worktree list --porcelain | sed -n '1s/^worktree //p')" ]; then
        echo -e "${RED}Error: No worktree named $wanted${NC}"
        echo ""
        list_worktrees
        exit 1
    fi

    echo -e "${YELLOW}Cleaning up worktree: $worktree_path${NC}"

    # Step 1: Tear down the worktree's devstack first; once the worktree is gone,
    # nothing records which containers and volumes belonged to it.
    if [ -f "$worktree_path/.devstack.json" ]; then
        echo "Tearing down devstack..."
        bun "$DEVSTACK_CLI" down --repo-root "$worktree_path" || {
            echo -e "${RED}Error: devstack teardown failed; worktree kept so it can be retried${NC}"
            echo "If the stack is already gone, delete $worktree_path/.devstack.json and rerun."
            exit 1
        }
    fi

    # Step 2: Handle thoughts directory if it exists
    if [ -d "$worktree_path/thoughts" ]; then
        echo "Found thoughts directory, cleaning up..."

        # Try to use openlayer uninit command first
        if command -v openlayer >/dev/null 2>&1; then
            echo "Running openlayer thoughts uninit..."
            (cd "$worktree_path" && openlayer thoughts uninit --force) || {
                echo -e "${YELLOW}Warning: openlayer uninit failed, falling back to manual cleanup${NC}"

                # Fallback: Reset permissions on searchable directory if it exists
                if [ -d "$worktree_path/thoughts/searchable" ]; then
                    echo "Resetting permissions on thoughts/searchable..."
                    chmod -R 755 "$worktree_path/thoughts/searchable" 2>/dev/null || {
                        echo -e "${YELLOW}Warning: Could not reset all permissions, but continuing...${NC}"
                    }
                fi

                # Remove the entire thoughts directory
                echo "Removing thoughts directory..."
                rm -rf "$worktree_path/thoughts" || {
                    echo -e "${RED}Error: Could not remove thoughts directory${NC}"
                    echo "You may need to manually run: sudo rm -rf $worktree_path/thoughts"
                    exit 1
                }
            }
        else
            # No openlayer command available, do manual cleanup
            echo "openlayer command not found, using manual cleanup..."

            # Reset permissions on searchable directory if it exists
            if [ -d "$worktree_path/thoughts/searchable" ]; then
                echo "Resetting permissions on thoughts/searchable..."
                chmod -R 755 "$worktree_path/thoughts/searchable" 2>/dev/null || {
                    echo -e "${YELLOW}Warning: Could not reset all permissions, but continuing...${NC}"
                }
            fi

            # Remove the entire thoughts directory
            echo "Removing thoughts directory..."
            rm -rf "$worktree_path/thoughts" || {
                echo -e "${RED}Error: Could not remove thoughts directory${NC}"
                echo "You may need to manually run: sudo rm -rf $worktree_path/thoughts"
                exit 1
            }
        fi
    fi

    # Step 3: Remove the worktree
    echo "Removing git worktree..."
    if git worktree remove --force "$worktree_path"; then
        echo -e "${GREEN}✓ Worktree removed successfully${NC}"
    elif [ -z "$(find "$worktree_path" -mindepth 1 ! -name .DS_Store -print -quit)" ]; then
        # Finder can drop a .DS_Store into the directory while git deletes it.
        rm -rf "$worktree_path"
        echo -e "${GREEN}✓ Worktree removed successfully${NC}"
    else
        echo -e "${RED}Error: Failed to remove worktree${NC}"
        echo "The worktree might be in an inconsistent state."
        echo ""
        echo "Try manually running:"
        echo "  rm -rf $worktree_path"
        echo "  git worktree prune"
        exit 1
    fi

    # Step 4: Delete the branch only when that loses no commits; git refuses otherwise.
    if [ -n "$branch_name" ]; then
        if git branch -d "$branch_name" >/dev/null 2>&1; then
            echo -e "${GREEN}Branch $branch_name deleted${NC}"
        else
            echo -e "${YELLOW}Branch $branch_name kept: it has commits not merged into the current branch.${NC}"
            echo "If main already holds them (rebased or squashed), delete it with: git branch -D $branch_name"
        fi
    fi

    # Step 5: Prune worktree references
    echo "Pruning worktree references..."
    git worktree prune

    echo ""
    echo -e "${GREEN}✓ Cleanup complete!${NC}"
}

# Main logic
if [ $# -eq 0 ]; then
    # No arguments provided, list worktrees
    list_worktrees || exit 1
    echo ""
    echo "Usage: $0 <worktree_name_or_path>"
    echo "Example: $0 swift_fix_1430"
else
    # Worktree name provided
    cleanup_worktree "$1"
fi
