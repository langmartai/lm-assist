#!/bin/bash
# LM-Assist Services Manager
# Manage Core API and Web services

# Colors for output
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
MAGENTA='\033[0;35m'
NC='\033[0m' # No Color

# Project root directory (relative to script location)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$SCRIPT_DIR"

# Load environment configuration from .env if it exists
ENV_FILE="$PROJECT_ROOT/.env"
if [ -f "$ENV_FILE" ]; then
    set -a
    source <(grep -v '^\s*#' "$ENV_FILE" | grep -v '^\s*$' | grep '=')
    set +a
fi

# Platform detection
IS_WINDOWS=false
if [[ "$(uname -s)" == MINGW* ]] || [[ "$(uname -s)" == MSYS* ]] || [[ "$(uname -s)" == CYGWIN* ]]; then
    IS_WINDOWS=true
fi

# Detect host IP address (use fast methods to avoid PowerShell startup delay)
if [ "$IS_WINDOWS" = true ]; then
    # Use ipconfig (native, fast) instead of PowerShell (3-5s startup delay)
    HOST_IP=$(ipconfig 2>/dev/null | grep -A5 'Ethernet\|Wi-Fi' | grep 'IPv4' | head -1 | awk -F': ' '{print $2}' | tr -d '\r')
else
    HOST_IP=$(hostname -I 2>/dev/null | awk '{print $1}')
fi
if [ -z "$HOST_IP" ]; then
    HOST_IP="localhost"
fi

# Worktree-aware variable initialization
# If WORKTREE_NUMBER is set (via .env or environment), apply port offsets and file suffixes
WT_NUM="${WORKTREE_NUMBER:-}"
if [ -n "$WT_NUM" ]; then
    WT_SUFFIX="-wt-${WT_NUM}"
    WT_PORT_OFFSET="$WT_NUM"
else
    WT_SUFFIX=""
    WT_PORT_OFFSET=0
fi

# Ports (can be overridden via .env, offset by worktree number)
# Dev defaults: 3200/3948 — prod (npm package via `lm-assist start`) uses 3100/3848
API_PORT="${API_PORT:-$((3200 + WT_PORT_OFFSET))}"
WEB_PORT="${WEB_PORT:-$((3948 + WT_PORT_OFFSET))}"

# Opt-in HTTPS terminator (voice/secure-context transport): `--https` anywhere on
# the command line = LM_HTTPS=1. Serves https on WEB_PORT+1 (LM_HTTPS_PORT overrides).
for __arg in "$@"; do
    if [ "$__arg" = "--https" ]; then
        export LM_HTTPS=1
    fi
done

# Project paths
CORE_DIR="$PROJECT_ROOT/core"
WEB_DIR="$PROJECT_ROOT/web"

# PID files for tracking server processes
CORE_PID_FILE="$CORE_DIR/server.pid"
WEB_PID_FILE="$WEB_DIR/web.pid"

# Loopback API token — the Core gates every endpoint except /health behind the
# x-api-key header. dev+prod share <dataDir>/api-token, so one token works for both.
LM_API_TOKEN="$(cat "${LM_ASSIST_DATA_DIR:-$HOME/.lm-assist}/api-token" 2>/dev/null)"

# Log files
CORE_LOG="$CORE_DIR/server.log"
WEB_LOG="$WEB_DIR/web.log"
BUILD_LOG="/tmp/lm-assist-build${WT_SUFFIX}.log"

# ============================================================================
# Utility Functions
# ============================================================================

# Function to show header
show_header() {
    clear
    echo -e "${CYAN}=============================================================${NC}"
    echo -e "${CYAN}||${NC}        ${MAGENTA}LM-Assist Services Manager${NC}                      ${CYAN}||${NC}"
    echo -e "${CYAN}||${NC}        ${BLUE}Core API + Web${NC}                                  ${CYAN}||${NC}"
    echo -e "${CYAN}=============================================================${NC}"
    echo ""
}

# Function to check prerequisites
check_prerequisites() {
    local missing_deps=()
    local all_good=true

    if ! command -v node &> /dev/null; then
        missing_deps+=("node")
        all_good=false
    fi

    if ! command -v npm &> /dev/null; then
        missing_deps+=("npm")
        all_good=false
    fi

    if ! command -v curl &> /dev/null; then
        missing_deps+=("curl")
        all_good=false
    fi

    if ! command -v jq &> /dev/null; then
        missing_deps+=("jq")
        all_good=false
    fi

    if [ "$IS_WINDOWS" != true ] && ! command -v lsof &> /dev/null; then
        missing_deps+=("lsof")
        all_good=false
    fi

    if [ "$all_good" = false ]; then
        echo -e "${RED}---------------------------------------------------${NC}"
        echo -e "${RED}  MISSING REQUIRED DEPENDENCIES${NC}"
        echo -e "${RED}---------------------------------------------------${NC}"
        echo ""
        for dep in "${missing_deps[@]}"; do
            echo -e "  ${RED}x${NC} $dep"
        done
        echo ""
        return 1
    fi

    return 0
}

# Function to check if a port is in use (supports both IPv4 and IPv6)
check_port() {
    local port=$1
    if [ "$IS_WINDOWS" = true ]; then
        netstat -ano 2>/dev/null | grep -q ":${port}.*LISTENING"
        return $?
    fi
    # Check using lsof (both IPv4 and IPv6)
    if lsof -i ":$port" -sTCP:LISTEN -t >/dev/null 2>&1; then
        return 0
    fi
    # Fallback: check using ss
    if ss -tlnp 2>/dev/null | grep -q ":$port "; then
        return 0
    fi
    return 1
}

# Function to check if a port is responding to HTTP requests
check_port_responding() {
    local port=$1
    local timeout=${2:-5}
    local response=$(curl -s -o /dev/null -w "%{http_code}" --max-time "$timeout" "http://localhost:$port" 2>/dev/null || echo "000")
    [[ "$response" != "000" ]]
    return $?
}

# Function to kill process tree (parent and all children)
kill_process_tree() {
    local pid=$1
    local signal=${2:-TERM}

    if [ "$IS_WINDOWS" = true ]; then
        # taskkill doesn't work reliably from Git Bash (path mangling + permission issues)
        # node process.kill() is fast and works cross-platform
        node -e "try { process.kill($pid, 'SIGTERM'); } catch(e) {}" 2>/dev/null
        return $?
    fi

    # Get all child processes
    local children=$(pgrep -P "$pid" 2>/dev/null)

    # Kill children first
    for child in $children; do
        kill_process_tree "$child" "$signal"
    done

    # Kill the parent
    kill -"$signal" "$pid" 2>/dev/null
}

# Function to check if API server is healthy
check_api_health() {
    local response=$(curl -s -o /dev/null -w "%{http_code}" "http://localhost:$API_PORT/health" 2>/dev/null || echo "000")
    [[ "$response" == "200" ]]
    return $?
}

# Function to get process PID from file or port
get_process_pid() {
    local pid_file=$1
    local port=$2

    if [ -f "$pid_file" ]; then
        local pid=$(cat "$pid_file")
        if [ "$IS_WINDOWS" = true ]; then
            if tasklist //FI "PID eq $pid" 2>/dev/null | grep -q "$pid"; then
                echo "$pid"
                return 0
            fi
        else
            if kill -0 "$pid" 2>/dev/null; then
                echo "$pid"
                return 0
            fi
        fi
    fi
    # Fallback: find by port
    if [ "$IS_WINDOWS" = true ]; then
        netstat -ano 2>/dev/null | grep ":${port}.*LISTENING" | awk '{print $NF}' | head -1
    else
        lsof -i ":$port" -sTCP:LISTEN -t 2>/dev/null | head -1
    fi
}

# Function to check if hub is configured via .env
is_hub_configured() {
    [ -n "${TIER_AGENT_API_KEY:-}" ] && [ -n "${TIER_AGENT_HUB_URL:-}" ]
}

# ============================================================================
# Build Functions
# ============================================================================

# Function to check build status
check_build_status() {
    if [ -d "$CORE_DIR/dist" ]; then
        local src_time=$(find "$CORE_DIR/src" -name "*.ts" -newer "$CORE_DIR/dist" 2>/dev/null | head -1)

        if [ -z "$src_time" ]; then
            echo "up-to-date"
        else
            echo "outdated"
        fi
    else
        echo "not-built"
    fi
}

# Function to build project
build_project() {
    echo -e "${BLUE}Building core...${NC}"

    # Check if node_modules exists (workspace hoists to root)
    if [ ! -d "$PROJECT_ROOT/node_modules" ]; then
        echo -e "${YELLOW}Installing dependencies...${NC}"
        cd "$PROJECT_ROOT"
        # --ignore-scripts: skip onnxruntime-node's native postinstall (pulled in
        # transitively; it fails on a fresh tree). sqlite is lazy-loaded, so the
        # skipped better-sqlite3 native build is harmless for a dev build.
        npm install --ignore-scripts > "$BUILD_LOG" 2>&1
        if [ $? -ne 0 ]; then
            echo -e "${RED}npm install failed. Check $BUILD_LOG${NC}"
            return 1
        fi
    fi

    # Build
    cd "$CORE_DIR"
    echo -e "${BLUE}Compiling TypeScript...${NC}"
    npm run build >> "$BUILD_LOG" 2>&1
    if [ $? -eq 0 ]; then
        echo -e "${GREEN}Build successful${NC}"
        return 0
    else
        echo -e "${RED}Build failed. Check $BUILD_LOG${NC}"
        return 1
    fi
}

# Function to deploy THIS checkout to the local prod install: pack -> install -> verify.
#
# The one-command path for "sync git to main, then deploy". It exists because the
# two-step version (pack, then install the printed path by hand) is how a deploy
# silently ships the wrong thing: a `core/dist`-only sync on 2026-07-28 missed
# `bin/lm-assist.js` entirely, and nothing noticed until the next audit. Packing
# and installing the SAME artifact removes the step a human can get wrong.
#
# Refuses a dirty or behind-origin checkout by default: the whole point is that
# what runs on the node equals what is on main. --allow-dirty when you are
# deliberately testing local changes.
deploy_local() {
    local allow_dirty=0
    for arg in "$@"; do
        case "$arg" in
            --allow-dirty|--force) allow_dirty=1 ;;
        esac
    done

    cd "$PROJECT_ROOT" || return 1

    echo -e "${BLUE}Deploying this checkout to the local prod install...${NC}"

    # --- provenance gate -------------------------------------------------
    if git -C "$PROJECT_ROOT" rev-parse --git-dir >/dev/null 2>&1; then
        local branch head dirty behind
        branch=$(git -C "$PROJECT_ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null)
        head=$(git -C "$PROJECT_ROOT" rev-parse --short HEAD 2>/dev/null)
        dirty=$(git -C "$PROJECT_ROOT" status --porcelain 2>/dev/null | wc -l | tr -d ' ')
        git -C "$PROJECT_ROOT" fetch origin --quiet 2>/dev/null || true
        behind=$(git -C "$PROJECT_ROOT" rev-list --count HEAD..origin/main 2>/dev/null || echo 0)
        echo -e "  source: ${BLUE}${branch}${NC} @ ${BLUE}${head}${NC}  (dirty=${dirty}, behind origin/main=${behind})"
        if [ "$allow_dirty" -eq 0 ]; then
            if [ "$dirty" != "0" ]; then
                echo -e "${RED}Refusing: working tree has ${dirty} uncommitted file(s).${NC}"
                echo -e "A deploy should be reproducible from git. Commit them, or pass ${BLUE}--allow-dirty${NC} to deploy local edits anyway."
                return 1
            fi
            if [ "$behind" != "0" ]; then
                echo -e "${RED}Refusing: this checkout is ${behind} commit(s) behind origin/main.${NC}"
                echo -e "Run ${BLUE}git pull${NC} first, or pass ${BLUE}--allow-dirty${NC} to deploy anyway."
                return 1
            fi
        elif [ "$dirty" != "0" ] || [ "$behind" != "0" ]; then
            echo -e "${YELLOW}--allow-dirty: deploying a build that does NOT match origin/main.${NC}"
        fi
    else
        echo -e "${YELLOW}Not a git checkout — deploying without a provenance check.${NC}"
    fi

    # --- pack ------------------------------------------------------------
    pack_prod || return 1
    local tgz
    tgz=$(ls -1 "$PROJECT_ROOT"/lm-assist-*.tgz 2>/dev/null | head -1)
    [ -z "$tgz" ] && { echo -e "${RED}No tarball to install.${NC}"; return 1; }

    # --- install ---------------------------------------------------------
    # `lm-assist upgrade --from` (not `npm i -g`): it also restarts services and
    # records the install source, so `lm-assist version` can tell you what is
    # actually running rather than what npm last published.
    echo -e "${BLUE}Installing ${tgz} via lm-assist upgrade --from ...${NC}"
    if ! command -v lm-assist >/dev/null 2>&1; then
        echo -e "${RED}lm-assist CLI not found on PATH — install it once with: npm install -g \"$tgz\"${NC}"
        return 1
    fi
    lm-assist upgrade --from "$tgz" || { echo -e "${RED}upgrade failed${NC}"; return 1; }

    # --- verify ----------------------------------------------------------
    # Deploying and reporting success without checking is the failure this whole
    # command exists to remove.
    echo -e "${BLUE}Verifying...${NC}"
    local ok=1
    local health
    health=$(curl -sf "http://127.0.0.1:${PROD_API_PORT:-3100}/health" >/dev/null 2>&1 && echo OK || echo DOWN)
    echo -e "  core health: ${health}"
    [ "$health" = "OK" ] || ok=0
    local installed
    installed=$(node -e "try{console.log(require('$(npm root -g)/lm-assist/package.json').version)}catch(e){console.log('?')}" 2>/dev/null)
    echo -e "  installed version: ${installed}"
    if command -v tmux >/dev/null 2>&1; then
        echo -e "  tmux sessions: $(tmux ls 2>&1 | head -3 | tr '\n' ' ')"
    fi
    if [ "$ok" -eq 1 ]; then
        echo -e "${GREEN}Deployed and healthy.${NC}"
        return 0
    fi
    echo -e "${RED}Deployed but Core is not healthy — check: lm-assist logs core${NC}"
    return 1
}

# Function to produce a prebuilt prod tarball (the supported deploy artifact).
#
# `npm pack` runs the root `prepare` script (build:core + build:web) and emits
# lm-assist-<ver>.tgz carrying core/dist + web/.next. Installing THAT tarball
# (`npm install -g ./lm-assist-*.tgz`, or `node_upgrade source=<abs .tgz>`)
# lays down the clean prod-only dependency tree — it does NOT rebuild from a git
# remote, so it avoids the onnxruntime-node postinstall failure that breaks
# `npm install -g github:…` / `lm-assist upgrade --from github:…`.
pack_prod() {
    echo -e "${BLUE}Packing prod tarball...${NC}"
    cd "$PROJECT_ROOT" || return 1
    # Always reconcile deps (idempotent) so the web build finds `next` etc. — a
    # merely-present but partial root node_modules would otherwise fail `next
    # build`. --ignore-scripts avoids onnxruntime-node's native postinstall.
    echo -e "${YELLOW}Ensuring dependencies (npm install --ignore-scripts)...${NC}"
    npm install --ignore-scripts > "$BUILD_LOG" 2>&1
    if [ $? -ne 0 ]; then
        echo -e "${RED}npm install failed. Check $BUILD_LOG${NC}"
        return 1
    fi
    rm -f "$PROJECT_ROOT"/lm-assist-*.tgz
    echo -e "${BLUE}Running npm pack (builds core + web)...${NC}"
    npm pack >> "$BUILD_LOG" 2>&1
    if [ $? -ne 0 ]; then
        echo -e "${RED}npm pack failed. Check $BUILD_LOG${NC}"
        return 1
    fi
    local tgz
    tgz=$(ls -1 "$PROJECT_ROOT"/lm-assist-*.tgz 2>/dev/null | head -1)
    if [ -z "$tgz" ]; then
        echo -e "${RED}npm pack produced no tarball. Check $BUILD_LOG${NC}"
        return 1
    fi
    echo -e "${GREEN}Packed: $tgz${NC}"
    echo -e "Install it:  ${BLUE}npm install -g \"$tgz\"${NC}"
    echo -e "Or deploy to a node:  ${BLUE}node_upgrade source=<abs path to this .tgz on that node>${NC}"
    return 0
}

# Function to check web build status
check_web_build_status() {
    if [ -d "$WEB_DIR/.next" ]; then
        local src_time=$(find "$WEB_DIR/src" -name "*.ts" -o -name "*.tsx" -o -name "*.css" 2>/dev/null | xargs -r stat -c '%Y' 2>/dev/null | sort -rn | head -1)
        local build_time=$(stat -c '%Y' "$WEB_DIR/.next" 2>/dev/null || echo "0")

        if [ -n "$src_time" ] && [ "$src_time" -gt "$build_time" ]; then
            echo "outdated"
        else
            echo "up-to-date"
        fi
    else
        echo "not-built"
    fi
}

# Function to build web (Next.js)
build_web() {
    echo -e "${BLUE}Building web...${NC}"

    # Check if node_modules exists (workspace hoists to root)
    if [ ! -d "$PROJECT_ROOT/node_modules" ]; then
        echo -e "${YELLOW}Installing dependencies...${NC}"
        cd "$PROJECT_ROOT"
        # --ignore-scripts: skip onnxruntime-node's native postinstall (pulled in
        # transitively; it fails on a fresh tree). sqlite is lazy-loaded, so the
        # skipped better-sqlite3 native build is harmless for a dev build.
        npm install --ignore-scripts > "$BUILD_LOG" 2>&1
        if [ $? -ne 0 ]; then
            echo -e "${RED}npm install failed. Check $BUILD_LOG${NC}"
            return 1
        fi
    fi

    cd "$WEB_DIR"
    echo -e "${BLUE}Running next build...${NC}"
    NEXT_PUBLIC_LOCAL_API_PORT=$API_PORT npx next build >> "$BUILD_LOG" 2>&1
    if [ $? -eq 0 ]; then
        echo -e "${GREEN}Web build successful${NC}"
        return 0
    else
        echo -e "${RED}Web build failed. Check $BUILD_LOG${NC}"
        return 1
    fi
}

# Function to clean lm-assist data directory (~/.lm-assist)
clean_data() {
    local auto_confirm=0
    for arg in "$@"; do
        if [ "$arg" = "-y" ] || [ "$arg" = "--yes" ]; then
            auto_confirm=1
        fi
    done

    local data_dir="$HOME/.lm-assist"

    if [ ! -d "$data_dir" ]; then
        echo -e "${YELLOW}Data directory not found: $data_dir${NC}"
        return 0
    fi

    # Show what will be deleted
    echo -e "${BLUE}Data directory: ${YELLOW}$data_dir${NC}"
    echo ""
    local total_size
    total_size=$(du -sh "$data_dir" 2>/dev/null | cut -f1)
    echo -e "  Total size:  ${YELLOW}${total_size}${NC}"
    echo ""
    echo -e "${RED}WARNING: This will permanently delete all lm-assist data including:${NC}"
    echo "  - Vector store (LanceDB index)"
    echo "  - Milestone cache"
    echo "  - Knowledge documents"
    echo "  - Configuration and logs"
    echo ""

    if [ "$auto_confirm" -eq 1 ]; then
        echo -e "${YELLOW}Auto-confirming with -y flag${NC}"
    else
        # First confirmation
        echo -n "Are you sure you want to delete $data_dir? Type 'yes' to confirm: "
        read -r confirm1
        if [ "$confirm1" != "yes" ]; then
            echo -e "${YELLOW}Cancelled.${NC}"
            return 0
        fi

        # Second confirmation
        echo -n "Confirm again — type 'yes' to permanently delete all data: "
        read -r confirm2
        if [ "$confirm2" != "yes" ]; then
            echo -e "${YELLOW}Cancelled.${NC}"
            return 0
        fi
    fi

    # Check and stop services on both dev and prod ports
    echo ""
    local any_running=false

    # Dev ports
    if check_port $API_PORT || check_port $WEB_PORT; then
        echo -e "${BLUE}Stopping dev services (ports $API_PORT/$WEB_PORT)...${NC}"
        check_port $WEB_PORT && stop_web
        check_port $API_PORT && stop_core
        any_running=true
    fi

    # Prod ports (3100/3848) — stop if running and different from dev ports
    local PROD_API_PORT=$((3100 + WT_PORT_OFFSET))
    local PROD_WEB_PORT=$((3848 + WT_PORT_OFFSET))
    if [ "$PROD_API_PORT" != "$API_PORT" ] || [ "$PROD_WEB_PORT" != "$WEB_PORT" ]; then
        if check_port $PROD_API_PORT || check_port $PROD_WEB_PORT; then
            echo -e "${BLUE}Stopping prod services (ports $PROD_API_PORT/$PROD_WEB_PORT)...${NC}"
            check_port $PROD_WEB_PORT && fuser -k "$PROD_WEB_PORT/tcp" 2>/dev/null
            check_port $PROD_API_PORT && fuser -k "$PROD_API_PORT/tcp" 2>/dev/null
            any_running=true
        fi
    fi

    if [ "$any_running" = true ]; then
        sleep 1
    else
        echo -e "${GREEN}Services already stopped${NC}"
    fi

    echo -e "${BLUE}Deleting $data_dir...${NC}"
    rm -rf "$data_dir"
    echo -e "${GREEN}Done. Data directory deleted.${NC}"
}

# ============================================================================
# Microkernel / Scoped Lifecycle Helpers
# ============================================================================

LIFECYCLE_HELPER="$CORE_DIR/dist/lifecycle-scope.js"

# Probe running Core role (`lm-kernel` or `monolith`, empty if down)
probe_core_role() {
    local ap="${1:-$API_PORT}"
    local health
    health=$(curl -s --max-time 3 "http://127.0.0.1:$ap/health" 2>/dev/null) || return 0
    [ -z "$health" ] && return 0
    node -e "try{const j=JSON.parse(process.argv[1]);console.log(j.role||(j.data&&j.data.role)||'monolith')}catch{}" "$health" 2>/dev/null || true
}

ensure_lifecycle_helper() {
    if [ ! -f "$LIFECYCLE_HELPER" ]; then
        echo -e "${YELLOW}Building core (lifecycle-scope helper missing)...${NC}"
        build_project || return 1
    fi
    return 0
}

record_dev_fingerprint() {
    [ -f "$LIFECYCLE_HELPER" ] || return 0
    node "$LIFECYCLE_HELPER" record-fingerprint --port "$API_PORT" --web-port "$WEB_PORT" --root "$PROJECT_ROOT" --env dev >/dev/null 2>&1 || true
}

_print_component_action_output() {
    local json="$1"
    node -e "
      try {
        const d = JSON.parse(process.argv[1]);
        if (!d.available) { console.log('  Note: ' + (d.message || 'Core has no /components endpoint (monolithic mode)')); process.exit(0); }
        const list = d.results || [];
        if (list.length === 0) { console.log('  (no matching optional components)'); process.exit(0); }
        for (const r of list) {
          if (r.ok) {
            const gen = r.component && r.component.generation != null ? ' (gen ' + r.component.generation + (r.component.pid ? ', PID ' + r.component.pid : '') + ')' : (r.rebuild && r.rebuild.newGeneration != null ? ' (rebuilt, gen ' + r.rebuild.newGeneration + ')' : '');
            const st = r.component ? r.component.state : (r.rebuild && r.rebuild.swapped ? 'swapped' : 'ok');
            console.log('  Component ' + r.id + ': ' + st + gen);
          } else {
            console.error('  Component ' + r.id + ': FAILED — ' + (r.error || 'unknown error'));
          }
        }
      } catch (e) { console.error(e.message); }
    " "$json"
}

run_components_action() {
    local action="$1"
    shift
    ensure_lifecycle_helper || return 1
    if ! check_port "$API_PORT"; then
        echo -e "${YELLOW}Core API is not running on port $API_PORT — cannot ${action} component(s)${NC}"
        return 1
    fi
    local out rc=0
    out=$(node "$LIFECYCLE_HELPER" component-action --port "$API_PORT" --action "$action" "$@") || rc=$?
    _print_component_action_output "$out"
    if [ "$rc" -eq 2 ]; then
        return 2
    fi
    return "$rc"
}

# ============================================================================
# Core API Server Functions
# ============================================================================

# Function to start Core API server (optional mode: auto|kernel|legacy)
start_core() {
    local requested_mode="${1:-${LM_ASSIST_MODE:-auto}}"
    echo -e "${BLUE}Starting Core API Server...${NC}"

    if check_port $API_PORT; then
        echo -e "${YELLOW}Core API is already running on port $API_PORT${NC}"
        return 0
    fi

    # Check build status
    local build_status=$(check_build_status)
    if [ "$build_status" = "not-built" ] || [ "$build_status" = "outdated" ]; then
        echo -e "${YELLOW}Build is $build_status. Building first...${NC}"
        build_project
        if [ $? -ne 0 ]; then
            return 1
        fi
    fi

    cd "$CORE_DIR"

    # Start the server with environment variables preserved
    local env_vars=""
    if [ -n "${ANTHROPIC_API_KEY:-}" ]; then
        env_vars="$env_vars ANTHROPIC_API_KEY=$ANTHROPIC_API_KEY"
    fi
    if [ -n "${TIER_AGENT_HUB_URL:-}" ]; then
        env_vars="$env_vars TIER_AGENT_HUB_URL=$TIER_AGENT_HUB_URL"
    fi
    if [ -n "${TIER_AGENT_API_KEY:-}" ]; then
        env_vars="$env_vars TIER_AGENT_API_KEY=$TIER_AGENT_API_KEY"
    fi
    # The HTTPS terminator (LM_HTTPS=1) proxies to the web port — tell core which one
    # (worktree offsets shift it). LM_HTTPS itself inherits through `env` when exported.
    env_vars="$env_vars WEB_PORT=$WEB_PORT"

    local launch_label="Core API"
    if [ "$requested_mode" = "kernel" ] && [ -f "$CORE_DIR/dist/kernel/index.js" ]; then
        local hub_flag=""
        if is_hub_configured; then
            hub_flag="--connect-hub"
        fi
        env_vars="$env_vars ASSIST_WEB_PORT=$WEB_PORT"
        launch_label="Core Kernel (lm-kernel)"
        nohup env $env_vars node dist/cli.js kernel --port $API_PORT $hub_flag > "$CORE_LOG" 2>&1 &
    else
        nohup env $env_vars node dist/cli.js serve --port $API_PORT --project "$HOME" > "$CORE_LOG" 2>&1 &
    fi

    local pid=$!
    echo "$pid" > "$CORE_PID_FILE"

    # Wait for server to start
    echo -n "Waiting for server to start"
    for i in {1..15}; do
        sleep 1
        echo -n "."
        if check_api_health; then
            echo ""
            echo -e "${GREEN}${launch_label} started on port $API_PORT (PID: $pid)${NC}"
            echo -e "${CYAN}   URL: http://localhost:$API_PORT${NC}"
            if [ -n "${LM_HTTPS:-}" ]; then
                echo -e "${CYAN}   HTTPS: https://$HOST_IP:${LM_HTTPS_PORT:-$((WEB_PORT + 1))} (voice-capable; accept the self-signed cert once per device)${NC}"
            fi
            record_dev_fingerprint
            return 0
        fi
    done

    echo ""
    echo -e "${RED}Failed to start Core API. Check $CORE_LOG${NC}"
    return 1
}

# Function to stop Core API server
stop_core() {
    echo -e "${BLUE}Stopping Core API...${NC}"

    local pid=$(get_process_pid "$CORE_PID_FILE" "$API_PORT")
    local stopped=false

    if [ -n "$pid" ]; then
        kill_process_tree "$pid" TERM
        stopped=true
        # Wait up to 3s for graceful shutdown (hub disconnect, etc.)
        for i in {1..6}; do
            if ! kill -0 "$pid" 2>/dev/null; then break; fi
            sleep 0.5
        done
    fi

    # Kill anything still holding the port (only reached if graceful shutdown didn't release it)
    if [ "$IS_WINDOWS" = true ]; then
        local port_pids=$(netstat -ano 2>/dev/null | grep ":${API_PORT}.*LISTENING" | awk '{print $NF}' | sort -u)
    else
        local port_pids=$(lsof -i ":$API_PORT" -t 2>/dev/null)
    fi
    for port_pid in $port_pids; do
        if [ -n "$port_pid" ]; then
            echo -e "${YELLOW}   Killing process on port $API_PORT: $port_pid${NC}"
            if [ "$IS_WINDOWS" = true ]; then
                node -e "try { process.kill($port_pid, 'SIGTERM'); } catch(e) {}" 2>/dev/null
            else
                kill -9 "$port_pid" 2>/dev/null
            fi
            stopped=true
        fi
    done

    rm -f "$CORE_PID_FILE"

    if [ "$stopped" = true ]; then
        echo -e "${GREEN}Core API stopped${NC}"
    else
        echo -e "${YELLOW}Core API was not running${NC}"
    fi
}

# Function to restart Core API server (preserves lm-kernel mode if currently running)
restart_core() {
    local requested_mode="${1:-auto}"
    if [ "$requested_mode" = "auto" ]; then
        local prev_role
        prev_role=$(probe_core_role "$API_PORT")
        if [ "$prev_role" = "lm-kernel" ]; then
            requested_mode="kernel"
        fi
    fi
    echo -e "${BLUE}Restarting Core API${NC}$([ "$requested_mode" = "kernel" ] && echo " (preserving lm-kernel mode)")..."
    stop_core
    sleep 2
    start_core "$requested_mode"

    # Auto-reconnect hub client if configured
    if is_hub_configured && check_api_health; then
        echo ""
        echo -e "${BLUE}Auto-reconnecting Hub Client...${NC}"
        sleep 3
        local hub_status=$(curl -s -H "x-api-key: $LM_API_TOKEN" "http://localhost:$API_PORT/hub/status" 2>/dev/null)
        local hub_auth=$(echo "$hub_status" | jq -r '.data.authenticated // false' 2>/dev/null)
        local hub_gw=$(echo "$hub_status" | jq -r '.data.gatewayId // ""' 2>/dev/null)

        if [ "$hub_auth" = "true" ]; then
            echo -e "${GREEN}Hub Client reconnected (gateway: ${hub_gw})${NC}"
        else
            echo -e "${YELLOW}Hub Client connecting... (will auto-retry)${NC}"
        fi
    fi
}

# ============================================================================
# Web Functions
# ============================================================================

# Function to check web dependencies
check_web_deps() {
    # Workspace hoists node_modules to root; check there
    if [ ! -d "$PROJECT_ROOT/node_modules" ]; then
        echo -e "${YELLOW}Installing dependencies...${NC}"
        cd "$PROJECT_ROOT"
        npm install --ignore-scripts > /dev/null 2>&1
        if [ $? -ne 0 ]; then
            echo -e "${RED}Failed to install dependencies${NC}"
            return 1
        fi
    fi
    return 0
}

# Function to start web
start_web() {
    echo -e "${BLUE}Starting Web...${NC}"

    if [ ! -d "$WEB_DIR" ]; then
        echo -e "${RED}Web directory not found: $WEB_DIR${NC}"
        return 1
    fi

    if check_port $WEB_PORT; then
        if check_port_responding $WEB_PORT 3; then
            echo -e "${YELLOW}Web is already running on port $WEB_PORT${NC}"
            return 0
        else
            # Port in use but not responding - stuck process
            echo -e "${YELLOW}Port $WEB_PORT is occupied by a stuck process, cleaning up...${NC}"
            local stuck_pids=$(lsof -i ":$WEB_PORT" -t 2>/dev/null)
            for pid in $stuck_pids; do
                kill_process_tree "$pid" KILL
            done
            sleep 2
        fi
    fi

    check_web_deps || return 1

    cd "$WEB_DIR"

    # Check web build status
    local web_build_status=$(check_web_build_status)
    if [ "$web_build_status" = "not-built" ] || [ "$web_build_status" = "outdated" ]; then
        echo -e "${YELLOW}Web build is $web_build_status. Building first...${NC}"
        build_web
        if [ $? -ne 0 ]; then
            return 1
        fi
    fi

    # Start the production server
    # Prefer standalone mode (works reliably with npm global installs)
    local standalone_server="$WEB_DIR/.next/standalone/web/server.js"
    if [ -f "$standalone_server" ]; then
        # Link static assets into standalone dir (standalone doesn't bundle them)
        if [ ! -e "$WEB_DIR/.next/standalone/web/.next/static" ] && [ -d "$WEB_DIR/.next/static" ]; then
            ln -s "$WEB_DIR/.next/static" "$WEB_DIR/.next/standalone/web/.next/static" 2>/dev/null || true
        fi
        if [ ! -e "$WEB_DIR/.next/standalone/web/public" ] && [ -d "$WEB_DIR/public" ]; then
            ln -s "$WEB_DIR/public" "$WEB_DIR/.next/standalone/web/public" 2>/dev/null || true
        fi
        nohup env HOSTNAME="0.0.0.0" PORT=$WEB_PORT NEXT_PUBLIC_LOCAL_API_PORT=$API_PORT LM_LOCAL_API_PORT=$API_PORT node "$standalone_server" > "$WEB_LOG" 2>&1 &
    else
        nohup env NEXT_PUBLIC_LOCAL_API_PORT=$API_PORT LM_LOCAL_API_PORT=$API_PORT npx next start -p $WEB_PORT > "$WEB_LOG" 2>&1 &
    fi

    local pid=$!
    echo "$pid" > "$WEB_PID_FILE"

    # Wait for server to start
    echo -n "Waiting for Web to start"
    for i in {1..15}; do
        sleep 1
        echo -n "."
        if check_port $WEB_PORT && check_port_responding $WEB_PORT 2; then
            echo ""
            echo -e "${GREEN}Web started on port $WEB_PORT (PID: $pid)${NC}"
            echo -e "${CYAN}   URL: http://localhost:$WEB_PORT${NC}"
            record_dev_fingerprint
            return 0
        fi
    done

    echo ""
    echo -e "${RED}Failed to start Web. Check $WEB_LOG${NC}"

    # Show last few lines of log for debugging
    if [ -f "$WEB_LOG" ]; then
        echo -e "${YELLOW}Last 10 lines of log:${NC}"
        tail -10 "$WEB_LOG"
    fi

    return 1
}

# Function to stop web
stop_web() {
    echo -e "${BLUE}Stopping Web...${NC}"

    local pid=$(get_process_pid "$WEB_PID_FILE" "$WEB_PORT")
    local stopped=false

    if [ -n "$pid" ]; then
        kill_process_tree "$pid" TERM
        stopped=true
        # Wait up to 3s for graceful shutdown
        for i in {1..6}; do
            if ! kill -0 "$pid" 2>/dev/null; then break; fi
            sleep 0.5
        done
    fi

    # Kill anything still holding the port (only reached if graceful shutdown didn't release it)
    if [ "$IS_WINDOWS" = true ]; then
        local port_pids=$(netstat -ano 2>/dev/null | grep ":${WEB_PORT}.*LISTENING" | awk '{print $NF}' | sort -u)
    else
        local port_pids=$(lsof -i ":$WEB_PORT" -t 2>/dev/null)
    fi
    for port_pid in $port_pids; do
        if [ -n "$port_pid" ]; then
            echo -e "${YELLOW}   Killing process on port $WEB_PORT: $port_pid${NC}"
            if [ "$IS_WINDOWS" = true ]; then
                node -e "try { process.kill($port_pid, 'SIGTERM'); } catch(e) {}" 2>/dev/null
            else
                kill -9 "$port_pid" 2>/dev/null
            fi
            stopped=true
        fi
    done

    rm -f "$WEB_PID_FILE"

    if [ "$stopped" = true ]; then
        echo -e "${GREEN}Web stopped${NC}"
    else
        echo -e "${YELLOW}Web was not running${NC}"
    fi
}

# Function to restart web
restart_web() {
    echo -e "${BLUE}Restarting Web...${NC}"
    stop_web
    sleep 2
    start_web
}

# ============================================================================
# Hub Client Functions
# ============================================================================

# Function to show detailed hub status
show_hub_status() {
    echo -e "${BLUE}Hub Client Status:${NC}"
    echo ""
    if ! is_hub_configured; then
        echo -e "  Configured:  ${RED}No${NC}"
        echo -e "  ${YELLOW}Set TIER_AGENT_API_KEY and TIER_AGENT_HUB_URL in .env${NC}"
    elif ! check_api_health; then
        echo -e "  Configured:  ${GREEN}Yes${NC}"
        echo -e "  Hub URL:     ${CYAN}${TIER_AGENT_HUB_URL}${NC}"
        echo -e "  API Key:     ${CYAN}${TIER_AGENT_API_KEY:0:16}...${NC}"
        echo -e "  API Server:  ${RED}Not running${NC}"
    else
        local hub_json=$(curl -s -H "x-api-key: $LM_API_TOKEN" "http://localhost:$API_PORT/hub/status" 2>/dev/null)
        local hub_connected=$(echo "$hub_json" | jq -r '.data.connected // false' 2>/dev/null)
        local hub_auth=$(echo "$hub_json" | jq -r '.data.authenticated // false' 2>/dev/null)
        local hub_gw=$(echo "$hub_json" | jq -r '.data.gatewayId // "none"' 2>/dev/null)
        local hub_url=$(echo "$hub_json" | jq -r '.data.hubUrl // "unknown"' 2>/dev/null)
        local hub_retries=$(echo "$hub_json" | jq -r '.data.reconnectAttempts // 0' 2>/dev/null)
        local hub_last=$(echo "$hub_json" | jq -r '.data.lastConnected // "never"' 2>/dev/null)
        local hub_key_prefix=$(echo "$hub_json" | jq -r '.data.apiKeyPrefix // "***"' 2>/dev/null)

        echo -e "  Configured:      ${GREEN}Yes${NC}"
        echo -e "  Hub URL:         ${CYAN}${hub_url}${NC}"
        echo -e "  API Key:         ${CYAN}${hub_key_prefix}${NC}"

        if [ "$hub_auth" = "true" ]; then
            echo -e "  Status:          ${GREEN}Connected & Authenticated${NC}"
            echo -e "  Gateway ID:      ${CYAN}${hub_gw}${NC}"
        elif [ "$hub_connected" = "true" ]; then
            echo -e "  Status:          ${YELLOW}Connected (auth pending)${NC}"
        else
            echo -e "  Status:          ${RED}Disconnected${NC}"
            if [ "$hub_retries" -gt 0 ] 2>/dev/null; then
                echo -e "  Reconnect:       ${YELLOW}Attempt ${hub_retries}${NC}"
            fi
        fi

        if [ "$hub_last" != "never" ] && [ "$hub_last" != "null" ]; then
            echo -e "  Last Connected:  ${CYAN}${hub_last}${NC}"
        fi
    fi
    echo ""
}

# Function to start/connect the hub client
start_hub() {
    echo -e "${BLUE}Starting Hub Client...${NC}"

    if ! check_api_health; then
        echo -e "${RED}Core API is not running. Start it first: $0 start core${NC}"
        return 1
    fi

    if ! is_hub_configured; then
        echo -e "${RED}Hub not configured. Set TIER_AGENT_API_KEY and TIER_AGENT_HUB_URL in .env${NC}"
        return 1
    fi

    # Check if already connected
    local status=$(curl -s -H "x-api-key: $LM_API_TOKEN" "http://localhost:$API_PORT/hub/status" 2>/dev/null)
    local connected=$(echo "$status" | jq -r '.data.connected // false' 2>/dev/null)

    if [ "$connected" = "true" ]; then
        local gw_id=$(echo "$status" | jq -r '.data.gatewayId // "unknown"' 2>/dev/null)
        echo -e "${YELLOW}Hub Client already connected (gateway: ${gw_id})${NC}"
        return 0
    fi

    # Connect
    local result=$(curl -s -X POST -H "x-api-key: $LM_API_TOKEN" "http://localhost:$API_PORT/hub/connect" 2>/dev/null)
    local success=$(echo "$result" | jq -r '.success // false' 2>/dev/null)

    if [ "$success" = "true" ]; then
        sleep 2
        local post_status=$(curl -s -H "x-api-key: $LM_API_TOKEN" "http://localhost:$API_PORT/hub/status" 2>/dev/null)
        local auth=$(echo "$post_status" | jq -r '.data.authenticated // false' 2>/dev/null)
        local gw_id=$(echo "$post_status" | jq -r '.data.gatewayId // "pending"' 2>/dev/null)

        if [ "$auth" = "true" ]; then
            echo -e "${GREEN}Hub Client connected & authenticated (gateway: ${gw_id})${NC}"
            echo -e "${CYAN}   Hub URL: ${TIER_AGENT_HUB_URL}${NC}"
        else
            echo -e "${YELLOW}Hub Client connected, authentication pending...${NC}"
            echo -e "${CYAN}   Hub URL: ${TIER_AGENT_HUB_URL}${NC}"
        fi
        return 0
    else
        local error=$(echo "$result" | jq -r '.error // "Unknown error"' 2>/dev/null)
        echo -e "${RED}Failed to start Hub Client: ${error}${NC}"
        echo -e "${YELLOW}   Hub will auto-retry connection in background${NC}"
        return 1
    fi
}

# Function to stop/disconnect the hub client
stop_hub() {
    echo -e "${BLUE}Stopping Hub Client...${NC}"

    if ! check_api_health; then
        echo -e "${YELLOW}Core API is not running - Hub Client already stopped${NC}"
        return 0
    fi

    local result=$(curl -s -X POST -H "x-api-key: $LM_API_TOKEN" "http://localhost:$API_PORT/hub/disconnect" 2>/dev/null)
    local success=$(echo "$result" | jq -r '.success // false' 2>/dev/null)

    if [ "$success" = "true" ]; then
        echo -e "${GREEN}Hub Client disconnected${NC}"
    else
        echo -e "${YELLOW}Hub Client was not connected${NC}"
    fi
}

# Function to reconnect the hub client
reconnect_hub() {
    echo -e "${BLUE}Reconnecting Hub Client...${NC}"

    if ! check_api_health; then
        echo -e "${RED}Core API is not running. Start it first: $0 start core${NC}"
        return 1
    fi

    if ! is_hub_configured; then
        echo -e "${RED}Hub not configured. Set TIER_AGENT_API_KEY and TIER_AGENT_HUB_URL in .env${NC}"
        return 1
    fi

    local result=$(curl -s -X POST -H "x-api-key: $LM_API_TOKEN" "http://localhost:$API_PORT/hub/reconnect" 2>/dev/null)
    local success=$(echo "$result" | jq -r '.success // false' 2>/dev/null)

    if [ "$success" = "true" ]; then
        sleep 2
        local post_status=$(curl -s -H "x-api-key: $LM_API_TOKEN" "http://localhost:$API_PORT/hub/status" 2>/dev/null)
        local auth=$(echo "$post_status" | jq -r '.data.authenticated // false' 2>/dev/null)
        local gw_id=$(echo "$post_status" | jq -r '.data.gatewayId // "pending"' 2>/dev/null)

        if [ "$auth" = "true" ]; then
            echo -e "${GREEN}Hub Client reconnected & authenticated (gateway: ${gw_id})${NC}"
        else
            echo -e "${YELLOW}Hub Client reconnected, authentication pending...${NC}"
        fi
        return 0
    else
        local error=$(echo "$result" | jq -r '.error // "Unknown error"' 2>/dev/null)
        echo -e "${RED}Failed to reconnect Hub Client: ${error}${NC}"
        return 1
    fi
}

# Function to restart the hub client (disconnect + connect)
restart_hub() {
    echo -e "${BLUE}Restarting Hub Client...${NC}"
    stop_hub
    sleep 1
    start_hub
}

# ============================================================================
# Combined Service Functions
# ============================================================================

# Function to start all services
start_all() {
    echo -e "${BLUE}Starting all services...${NC}"
    echo ""
    start_core
    echo ""
    start_web
    echo ""
    echo -e "${GREEN}All services started${NC}"
}

# Function to stop all services
stop_all() {
    echo -e "${BLUE}Stopping all services...${NC}"
    echo ""
    stop_web
    echo ""
    stop_core
    echo ""
    echo -e "${GREEN}All services stopped${NC}"
}

# Function to restart all services (forced full restart, preserves lm-kernel mode)
restart_all() {
    local requested_mode="${1:-auto}"
    if [ "$requested_mode" = "auto" ]; then
        local prev_role
        prev_role=$(probe_core_role "$API_PORT")
        if [ "$prev_role" = "lm-kernel" ]; then
            requested_mode="kernel"
        fi
    fi
    echo -e "${BLUE}Restarting all services${NC}$([ "$requested_mode" = "kernel" ] && echo " (preserving lm-kernel mode)")..."
    stop_web
    echo ""
    stop_core
    sleep 2
    echo ""
    start_core "$requested_mode"
    echo ""
    start_web
    echo ""
    echo -e "${GREEN}All services restarted${NC}"
}

# ============================================================================
# Non-Kernel / Component / Smart Restart Functions
# ============================================================================

start_non_kernel() {
    local include_stopped="${1:-0}"
    echo -e "${BLUE}Starting non-kernel layer (keeping lm-kernel intact)...${NC}"
    if check_port "$API_PORT"; then
        if [ "$include_stopped" = "1" ]; then
            run_components_action start --all-optional --exclude-web-ui || [ $? -eq 2 ] || true
        else
            run_components_action start --always-on --exclude-web-ui || [ $? -eq 2 ] || true
        fi
    fi
    echo ""
    start_web
}

stop_non_kernel() {
    echo -e "${BLUE}Stopping non-kernel layer (keeping lm-kernel alive)...${NC}"
    if check_port "$API_PORT"; then
        run_components_action stop --running --exclude-web-ui || [ $? -eq 2 ] || true
    fi
    echo ""
    stop_web
    local role
    role=$(probe_core_role "$API_PORT")
    if [ "$role" = "lm-kernel" ]; then
        echo -e "${GREEN}lm-kernel kept running on port $API_PORT (Hub/MCP preserved)${NC}"
    fi
}

restart_non_kernel() {
    local include_stopped="${1:-0}"
    local comp_action="${2:-restart}"
    local dry_run="${3:-0}"
    echo -e "${BLUE}Restarting non-kernel layer (keeping lm-kernel alive)...${NC}"
    if [ "$dry_run" = "0" ]; then
        local build_status
        build_status=$(check_build_status)
        if [ "$build_status" = "outdated" ]; then
            echo -e "${YELLOW}Core source changed — building core before hot-restarting workers...${NC}"
            build_project || return 1
        fi
        local web_status
        web_status=$(check_web_build_status)
        if [ "$web_status" = "outdated" ]; then
            echo -e "${YELLOW}Web source changed — building web before restart...${NC}"
            build_web || return 1
        fi
    fi

    if [ "$dry_run" = "1" ]; then
        echo -e "${CYAN}[dry-run] Would ${comp_action} active optional workers (keeping lm-kernel alive) and restart Web on port $WEB_PORT${NC}"
        return 0
    fi

    local comp_rc=0
    if check_port "$API_PORT"; then
        if [ "$include_stopped" = "1" ]; then
            run_components_action "$comp_action" --all-optional --exclude-web-ui || comp_rc=$?
        else
            run_components_action "$comp_action" --active --exclude-web-ui || comp_rc=$?
        fi
    fi
    echo ""
    restart_web
    local web_rc=$?
    if [ "$comp_rc" -ne 0 ] && [ "$comp_rc" -ne 2 ]; then
        return 1
    fi
    return "$web_rc"
}

smart_restart() {
    local dry_run="${1:-0}"
    local include_stopped="${2:-0}"
    local comp_action="${3:-restart}"

    echo -e "${BLUE}Smart restart (dev port $API_PORT / web $WEB_PORT)...${NC}"
    if [ "$dry_run" = "0" ]; then
        local build_status
        build_status=$(check_build_status)
        if [ "$build_status" = "not-built" ] || [ "$build_status" = "outdated" ]; then
            echo -e "${YELLOW}Core build is ${build_status} — building first...${NC}"
            build_project || return 1
        fi
        local web_status
        web_status=$(check_web_build_status)
        if [ "$web_status" = "outdated" ]; then
            echo -e "${YELLOW}Web build is outdated — building first...${NC}"
            build_web || return 1
        fi
    fi

    ensure_lifecycle_helper || return 1
    local extra_flags=()
    check_port "$WEB_PORT" && extra_flags+=(--web-running)
    [ "$include_stopped" = "1" ] && extra_flags+=(--include-stopped)

    local plan_json
    plan_json=$(node "$LIFECYCLE_HELPER" plan --port "$API_PORT" --web-port "$WEB_PORT" --root "$PROJECT_ROOT" --env dev "${extra_flags[@]}") || return 1

    node -e "
      const d = JSON.parse(process.argv[1]);
      const p = d.plan;
      console.log('  Mode: ' + p.mode + (d.changes ? ' (change source: ' + d.changes.source + ')' : ''));
      for (const r of (p.reasons || [])) console.log('  Plan: ' + r);
      if (p.skipKernelReason) console.log('  Kernel: KEPT (' + p.skipKernelReason + ')');
      if (p.restartComponents && p.restartComponents.length) console.log('  Components: ' + p.restartComponents.join(', '));
    " "$plan_json"

    if [ "$dry_run" = "1" ]; then
        echo -e "${CYAN}[dry-run] No services were modified.${NC}"
        return 0
    fi

    local do_kernel do_comps do_restart_web do_start_web
    do_kernel=$(echo "$plan_json" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.plan.restartKernel?'1':'0')")
    do_comps=$(echo "$plan_json" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log((d.plan.restartComponents||[]).join(','))")
    do_restart_web=$(echo "$plan_json" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.plan.restartWeb?'1':'0')")
    do_start_web=$(echo "$plan_json" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.plan.startWeb?'1':'0')")

    local rc=0
    if [ "$do_kernel" = "1" ]; then
        echo ""
        restart_core || rc=1
    fi
    if [ -n "$do_comps" ]; then
        echo ""
        run_components_action "$comp_action" --ids "$do_comps" || rc=1
    fi
    if [ "$do_restart_web" = "1" ]; then
        echo ""
        restart_web || rc=1
    elif [ "$do_start_web" = "1" ]; then
        echo ""
        start_web || rc=1
    fi

    [ "$rc" -eq 0 ] && [ "$do_kernel" = "1" ] && record_dev_fingerprint
    return "$rc"
}

# ============================================================================
# Status Function
# ============================================================================

# Helper to print status of a core+web+hub environment
# Usage: _print_env_status <label> <api_port> <web_port>
_print_env_status() {
    local label="$1"
    local ap="$2"
    local wp="$3"

    local api_up=false
    local web_up=false
    check_port "$ap" && api_up=true
    check_port "$wp" && web_up=true

    # Skip section if nothing running and this is not the dev section
    if [ "$api_up" = false ] && [ "$web_up" = false ] && [ "$label" != "DEV" ]; then
        echo -e "  ${YELLOW}Not running${NC}"
        echo ""
        return
    fi

    # Core API
    echo -n "  Core API (port $ap):     "
    if [ "$api_up" = true ]; then
        local health=$(curl -s "http://localhost:$ap/health" 2>/dev/null)
        local ok=$(echo "$health" | jq -r '.success // false' 2>/dev/null)
        if [ "$ok" = "true" ]; then
            local version=$(echo "$health" | jq -r '.data.version // "unknown"' 2>/dev/null)
            local role=$(echo "$health" | jq -r '.role // .data.role // "monolith"' 2>/dev/null)
            local uptime=$(echo "$health" | jq -r '.data.uptime // ""' 2>/dev/null)
            local up_tag=""
            [ -n "$uptime" ] && up_tag=", up ${uptime}s"
            echo -e "${GREEN}Running & Healthy${NC} [${CYAN}${role}${NC}] (v$version${up_tag})"
        else
            echo -e "${YELLOW}Running (Unhealthy)${NC}"
        fi
    else
        echo -e "${RED}Not Running${NC}"
    fi

    # Web
    echo -n "  Web (port $wp):          "
    if [ "$web_up" = true ]; then
        if check_port_responding "$wp" 3; then
            echo -e "${GREEN}Running${NC}"
        else
            echo -e "${YELLOW}Stuck (port in use but not responding)${NC}"
        fi
    else
        echo -e "${RED}Not Running${NC}"
    fi

    # Hub (only if core API is healthy)
    if [ "$api_up" = true ]; then
        echo -n "  Hub Client:              "
        if is_hub_configured; then
            local hub_status=$(curl -s -H "x-api-key: $LM_API_TOKEN" "http://localhost:$ap/hub/status" 2>/dev/null)
            local hub_auth=$(echo "$hub_status" | jq -r '.data.authenticated // false' 2>/dev/null)
            local hub_gw=$(echo "$hub_status" | jq -r '.data.gatewayId // ""' 2>/dev/null)
            local hub_retries=$(echo "$hub_status" | jq -r '.data.reconnectAttempts // 0' 2>/dev/null)

            if [ "$hub_auth" = "true" ]; then
                echo -e "${GREEN}Connected${NC} (${hub_gw})"
            elif [ "$(echo "$hub_status" | jq -r '.data.connected // false' 2>/dev/null)" = "true" ]; then
                echo -e "${YELLOW}Connected (auth pending)${NC}"
            else
                if [ "$hub_retries" -gt 0 ] 2>/dev/null; then
                    echo -e "${YELLOW}Reconnecting (attempt ${hub_retries})${NC}"
                else
                    echo -e "${RED}Disconnected${NC}"
                fi
            fi
        else
            echo -e "${YELLOW}Not configured${NC}"
        fi
    fi

    # Components breakdown (microkernel mode)
    if [ "$api_up" = true ] && [ -f "$LIFECYCLE_HELPER" ]; then
        local comp_filter="${4:-all}"
        local comp_out comp_rc=0
        comp_out=$(node "$LIFECYCLE_HELPER" components-status --port "$ap" --filter "$comp_filter" 2>/dev/null) || comp_rc=$?
        if [ "$comp_rc" -eq 0 ] && [ -n "$comp_out" ]; then
            echo -e "  Components:"
            echo "$comp_out"
        fi
    fi

    # URLs
    if [ "$api_up" = true ] || [ "$web_up" = true ]; then
        echo -e "  URLs:"
        [ "$api_up" = true ] && echo -e "    Core API:  ${CYAN}http://localhost:$ap${NC}"
        [ "$web_up" = true ] && echo -e "    Web:       ${CYAN}http://localhost:$wp${NC}"
    fi
    echo ""
}

# Function to check status of all services (optional filter: all|kernel|non-kernel|components|web|<id>, --json)
check_status() {
    local filter="all"
    local as_json=0
    local env_filter="auto"
    for arg in "$@"; do
        case "$arg" in
            --json) as_json=1 ;;
            --dev) env_filter="dev" ;;
            --prod) env_filter="prod" ;;
            core|api|kernel|--kernel|--core) filter="kernel" ;;
            non-kernel|nonkernel|workers|apps|--non-kernel|--no-kernel) filter="non-kernel" ;;
            components|component|--components) filter="components" ;;
            web|ui|--web|--ui) filter="web" ;;
            all|full|--all|--full) filter="all" ;;
            *) [ -n "$arg" ] && filter="$arg" ;;
        esac
    done

    local PROD_API_PORT=$((3100 + WT_PORT_OFFSET))
    local PROD_WEB_PORT=$((3848 + WT_PORT_OFFSET))

    if [ "$as_json" = "1" ] && [ -f "$LIFECYCLE_HELPER" ]; then
        local target_port="$API_PORT"
        [ "$env_filter" = "prod" ] && target_port="$PROD_API_PORT"
        node "$LIFECYCLE_HELPER" components-status --port "$target_port" --filter "$filter" --json
        return $?
    fi

    show_header
    echo -e "${BLUE}Checking service status...${NC}"
    echo ""

    # Worktree indicator
    if [ -n "$WT_NUM" ]; then
        echo -e "${MAGENTA}Worktree $WT_NUM${NC} (ports offset by +$WT_NUM)"
        echo ""
    fi

    # Build Status
    echo -n "Build Status:              "
    local build_status=$(check_build_status)
    case "$build_status" in
        "up-to-date")
            echo -e "${GREEN}Up to date${NC}"
            ;;
        "outdated")
            echo -e "${YELLOW}Outdated (source files changed)${NC}"
            ;;
        "not-built")
            echo -e "${RED}Not built${NC}"
            ;;
    esac
    echo ""

    # === DEV ===
    if [ "$env_filter" = "auto" ] || [ "$env_filter" = "dev" ]; then
        echo -e "${BLUE}=== DEV ===${NC} (./core.sh)"
        _print_env_status "DEV" "$API_PORT" "$WEB_PORT" "$filter"
    fi

    # === PROD ===
    if [ "$env_filter" = "auto" ] || [ "$env_filter" = "prod" ]; then
        echo -e "${BLUE}=== PROD ===${NC} (lm-assist start)"
        _print_env_status "PROD" "$PROD_API_PORT" "$PROD_WEB_PORT" "$filter"
    fi

    # Node.js / npm
    echo -n "Node.js:                   "
    local node_version=$(node --version 2>/dev/null || echo "not installed")
    echo -e "${CYAN}$node_version${NC}"

    echo -n "npm:                       "
    local npm_version=$(npm --version 2>/dev/null || echo "not installed")
    echo -e "${CYAN}$npm_version${NC}"
    echo ""
}

# ============================================================================
# Test Function
# ============================================================================

# Function to test API endpoints
test_api() {
    if ! check_port $API_PORT || ! check_api_health; then
        echo -e "${RED}Core API is not running${NC}"
        return 1
    fi

    echo -e "${BLUE}Testing API Endpoints...${NC}"
    echo ""

    # Health check
    echo -n "GET /health:     "
    local health=$(curl -s -w "%{http_code}" -o /tmp/lm-health.json "http://localhost:$API_PORT/health")
    if [ "$health" = "200" ]; then
        echo -e "${GREEN}OK${NC}"
    else
        echo -e "${RED}Failed ($health)${NC}"
    fi

    # Status check
    echo -n "GET /status:     "
    local status=$(curl -s -w "%{http_code}" -H "x-api-key: $LM_API_TOKEN" -o /tmp/lm-status.json "http://localhost:$API_PORT/status")
    if [ "$status" = "200" ]; then
        echo -e "${GREEN}OK${NC}"
    else
        echo -e "${RED}Failed ($status)${NC}"
    fi

    # Sessions list
    echo -n "GET /sessions:   "
    local sessions=$(curl -s -w "%{http_code}" -H "x-api-key: $LM_API_TOKEN" -o /tmp/lm-sessions.json "http://localhost:$API_PORT/sessions")
    if [ "$sessions" = "200" ]; then
        echo -e "${GREEN}OK${NC}"
    else
        echo -e "${RED}Failed ($sessions)${NC}"
    fi

    echo ""
    echo -e "${GREEN}API test complete${NC}"
}

# ============================================================================
# Log Functions
# ============================================================================

# Function to view logs by service name (CLI mode)
view_logs_cli() {
    local service="$1"

    case "$service" in
        core|api)
            if [ -f "$CORE_LOG" ]; then
                tail -100 "$CORE_LOG"
            else
                echo "No Core API log found"
            fi
            ;;
        web)
            if [ -f "$WEB_LOG" ]; then
                tail -100 "$WEB_LOG"
            else
                echo "No Web log found"
            fi
            ;;
        hub)
            if [ -f "$CORE_LOG" ]; then
                echo -e "${BLUE}Hub Client logs (from Core API log):${NC}"
                grep -i '\[Hub\|hub\|gateway\|websocket' "$CORE_LOG" | tail -100
            else
                echo "No Core API log (Hub logs are part of the Core API log)"
            fi
            ;;
        *)
            echo "Usage: $0 logs [core|web|hub]"
            ;;
    esac
}

# Function to view logs (interactive menu)
view_logs_menu() {
    echo -e "${CYAN}=============================================================${NC}"
    echo -e "${CYAN}  Log Viewer${NC}"
    echo -e "${CYAN}=============================================================${NC}"
    echo ""
    echo "  1) Core API Log"
    echo "  2) Web Log"
    echo "  3) Build Log"
    echo "  4) Follow Core API Log (tail -f)"
    echo "  5) Follow Web Log (tail -f)"
    echo "  0) Back to Menu"
    echo ""
    read -p "Select log to view: " log_choice

    case $log_choice in
        1)
            if [ -f "$CORE_LOG" ]; then
                less "$CORE_LOG"
            else
                echo -e "${YELLOW}No Core API log found${NC}"
            fi
            ;;
        2)
            if [ -f "$WEB_LOG" ]; then
                less "$WEB_LOG"
            else
                echo -e "${YELLOW}No Web log found${NC}"
            fi
            ;;
        3)
            if [ -f "$BUILD_LOG" ]; then
                less "$BUILD_LOG"
            else
                echo -e "${YELLOW}No build log found${NC}"
            fi
            ;;
        4)
            if [ -f "$CORE_LOG" ]; then
                echo -e "${YELLOW}Press Ctrl+C to exit${NC}"
                tail -f "$CORE_LOG"
            else
                echo -e "${YELLOW}No Core API log found${NC}"
            fi
            ;;
        5)
            if [ -f "$WEB_LOG" ]; then
                echo -e "${YELLOW}Press Ctrl+C to exit${NC}"
                tail -f "$WEB_LOG"
            else
                echo -e "${YELLOW}No Web log found${NC}"
            fi
            ;;
    esac
}

# ============================================================================
# Interactive Menu
# ============================================================================

# Function to show main menu
show_menu() {
    show_header
    echo -e "${CYAN}Service Management:${NC}"
    echo ""
    echo "  1) Check Status"
    echo "  2) Start All Services"
    echo "  3) Stop All Services"
    echo ""
    echo -e "${CYAN}Core API:${NC}"
    echo "  4) Start Core API / Kernel"
    echo "  5) Stop Core API / Kernel"
    echo "  6) Restart Core API / Kernel"
    echo ""
    echo -e "${CYAN}Microkernel / Non-Kernel:${NC}"
    echo "  14) Smart Restart (keep lm-kernel if unchanged)"
    echo "  15) Restart Non-Kernel (active workers + Web)"
    echo ""
    echo -e "${CYAN}Web:${NC}"
    echo "  7) Start Web"
    echo "  8) Stop Web"
    echo "  9) Restart Web"
    echo ""
    echo -e "${CYAN}Build Management:${NC}"
    echo "  10) Build Core (TypeScript)"
    echo "  11) Clean Data (~/.lm-assist)"
    echo ""
    echo -e "${CYAN}Tools:${NC}"
    echo "  12) View Logs"
    echo "  13) Test API Endpoints"
    echo ""
    echo "  0) Exit"
    echo ""
    echo -e "${CYAN}=============================================================${NC}"
    echo ""
}

# Function to handle menu selection
handle_menu() {
    local choice=$1

    case $choice in
        1)
            check_status
            ;;
        2)
            start_all
            ;;
        3)
            stop_all
            ;;
        4)
            start_core
            ;;
        5)
            stop_core
            ;;
        6)
            restart_core
            ;;
        7)
            start_web
            ;;
        8)
            stop_web
            ;;
        9)
            restart_web
            ;;
        10)
            build_project
            ;;
        11)
            clean_data
            ;;
        12)
            view_logs_menu
            ;;
        13)
            test_api
            ;;
        14)
            smart_restart
            ;;
        15)
            restart_non_kernel
            ;;
        0)
            echo -e "${GREEN}Goodbye!${NC}"
            exit 0
            ;;
        *)
            echo -e "${RED}Invalid option${NC}"
            ;;
    esac
}

# Main menu loop
main_loop() {
    # Check prerequisites first
    if ! check_prerequisites; then
        exit 1
    fi

    while true; do
        show_menu
        read -p "Select option: " choice
        handle_menu "$choice"
        echo ""
        read -p "Press Enter to continue..."
    done
}

# ============================================================================
# CLI Interface
# ============================================================================

# Helper to parse scoped lifecycle flags/targets for start/stop/restart
_dispatch_scoped_lifecycle() {
    local action="$1"
    shift
    local target=""
    local comp_ids=()
    local dry_run=0
    local rebuild=0
    local include_stopped=0
    local core_mode="auto"

    for arg in "$@"; do
        case "$arg" in
            --dry-run) dry_run=1 ;;
            --rebuild) rebuild=1 ;;
            --all-components|--include-stopped) include_stopped=1 ;;
            --mode=*) core_mode="${arg#--mode=}" ;;
            --smart|--auto|smart|auto) target="smart" ;;
            --all|--full|all|full) target="all" ;;
            --non-kernel|--no-kernel|non-kernel|nonkernel|workers|apps) target="non-kernel" ;;
            --components|components|component) target="components" ;;
            --kernel|--core|kernel|core|api) target="kernel" ;;
            --web|--ui|web|ui) target="web" ;;
            --hub|hub) target="hub" ;;
            --only=*)
                local vals="${arg#--only=}"
                IFS=',' read -ra _parts <<< "$vals"
                for p in "${_parts[@]}"; do
                    case "$p" in
                        non-kernel|nonkernel|workers|apps) target="non-kernel" ;;
                        components|component) target="components" ;;
                        kernel|core|api) target="kernel" ;;
                        web|ui) target="web" ;;
                        all|full) target="all" ;;
                        hub) target="hub" ;;
                        *) comp_ids+=("$p") ;;
                    esac
                done
                ;;
            -*)
                echo -e "${RED}Unknown option: $arg${NC}"
                return 1
                ;;
            *)
                IFS=',' read -ra _parts <<< "$arg"
                for p in "${_parts[@]}"; do
                    [ -n "$p" ] && comp_ids+=("$p")
                done
                ;;
        esac
    done

    local comp_action="restart"
    [ "$action" = "start" ] && comp_action="start"
    [ "$action" = "stop" ] && comp_action="stop"
    [ "$action" = "restart" ] && [ "$rebuild" = "1" ] && comp_action="rebuild"

    if [ "${#comp_ids[@]}" -gt 0 ]; then
        local joined
        joined=$(IFS=','; echo "${comp_ids[*]}")
        if [ "$dry_run" = "1" ]; then
            echo -e "${CYAN}[dry-run] Would ${comp_action} component(s): ${joined}${NC}"
            return 0
        fi
        run_components_action "$comp_action" --ids "$joined"
        return $?
    fi

    case "$action:$target" in
        start:|start:all)
            if [ "$dry_run" = "1" ]; then
                echo -e "${CYAN}[dry-run] Would start Core ($core_mode) and Web${NC}"
            elif [ "$core_mode" != "auto" ]; then
                start_core "$core_mode" && echo "" && start_web
            else
                start_all
            fi
            ;;
        start:kernel)
            [ "$dry_run" = "1" ] && echo -e "${CYAN}[dry-run] Would start Core ($core_mode)${NC}" || start_core "$core_mode"
            ;;
        start:non-kernel)
            [ "$dry_run" = "1" ] && echo -e "${CYAN}[dry-run] Would start non-kernel layer and Web${NC}" || start_non_kernel "$include_stopped"
            ;;
        start:components)
            if [ "$dry_run" = "1" ]; then
                echo -e "${CYAN}[dry-run] Would start optional components${NC}"
            elif [ "$include_stopped" = "1" ]; then
                run_components_action start --all-optional --exclude-web-ui
            else
                run_components_action start --always-on --exclude-web-ui
            fi
            ;;
        start:web)
            [ "$dry_run" = "1" ] && echo -e "${CYAN}[dry-run] Would start Web${NC}" || start_web
            ;;
        start:hub)
            [ "$dry_run" = "1" ] && echo -e "${CYAN}[dry-run] Would connect Hub${NC}" || start_hub
            ;;

        stop:|stop:all)
            [ "$dry_run" = "1" ] && echo -e "${CYAN}[dry-run] Would stop Web and Core${NC}" || stop_all
            ;;
        stop:kernel)
            [ "$dry_run" = "1" ] && echo -e "${CYAN}[dry-run] Would stop Core${NC}" || stop_core
            ;;
        stop:non-kernel)
            [ "$dry_run" = "1" ] && echo -e "${CYAN}[dry-run] Would stop running optional workers and Web (keeping lm-kernel)${NC}" || stop_non_kernel
            ;;
        stop:components)
            [ "$dry_run" = "1" ] && echo -e "${CYAN}[dry-run] Would stop running optional components${NC}" || run_components_action stop --running --exclude-web-ui
            ;;
        stop:web)
            [ "$dry_run" = "1" ] && echo -e "${CYAN}[dry-run] Would stop Web${NC}" || stop_web
            ;;
        stop:hub)
            [ "$dry_run" = "1" ] && echo -e "${CYAN}[dry-run] Would disconnect Hub${NC}" || stop_hub
            ;;

        restart:|restart:smart)
            smart_restart "$dry_run" "$include_stopped" "$comp_action"
            ;;
        restart:all)
            [ "$dry_run" = "1" ] && echo -e "${CYAN}[dry-run] Would force full restart of Core ($core_mode) and Web${NC}" || restart_all "$core_mode"
            ;;
        restart:kernel)
            [ "$dry_run" = "1" ] && echo -e "${CYAN}[dry-run] Would restart Core ($core_mode)${NC}" || restart_core "$core_mode"
            ;;
        restart:non-kernel)
            restart_non_kernel "$include_stopped" "$comp_action" "$dry_run"
            ;;
        restart:components)
            if [ "$dry_run" = "1" ]; then
                echo -e "${CYAN}[dry-run] Would ${comp_action} active optional components${NC}"
            elif [ "$include_stopped" = "1" ]; then
                run_components_action "$comp_action" --all-optional --exclude-web-ui
            else
                run_components_action "$comp_action" --active --exclude-web-ui
            fi
            ;;
        restart:web)
            [ "$dry_run" = "1" ] && echo -e "${CYAN}[dry-run] Would restart Web${NC}" || restart_web
            ;;
        restart:hub)
            [ "$dry_run" = "1" ] && echo -e "${CYAN}[dry-run] Would restart Hub${NC}" || restart_hub
            ;;
        *)
            echo -e "${RED}Unsupported target '${target}' for ${action}${NC}"
            return 1
            ;;
    esac
}

# Handle command line arguments
case "${1:-}" in
    start)
        _dispatch_scoped_lifecycle start "${@:2}"
        ;;
    stop)
        _dispatch_scoped_lifecycle stop "${@:2}"
        ;;
    restart)
        _dispatch_scoped_lifecycle restart "${@:2}"
        ;;
    status)
        check_status "${@:2}"
        ;;
    build)
        build_project
        ;;
    pack)
        pack_prod
        ;;
    deploy)
        deploy_local "${@:2}"
        ;;
    cleandata)
        clean_data "${@:2}"
        ;;
    test)
        test_api
        ;;
    panes)
        # Pane shims deploy through a DIFFERENT channel than the server that talks to them:
        # the server rides `build`, the shim rides a copy into the node's apps root. See
        # docs/ui-panes-deploy.md.
        case "${2:-check}" in
            check)
                node "$CORE_DIR/scripts/sync-ui-shims.js" --check
                ;;
            sync)
                node "$CORE_DIR/scripts/sync-ui-shims.js"
                ;;
            *)
                echo "Usage: $0 panes [check|sync]"
                echo ""
                echo "  check   Report installed panes whose lmui.js differs from this build (default)"
                echo "  sync    Re-copy the canonical shim over every stale installed pane"
                echo ""
                echo "Run 'sync' after any deploy that changed ui-apps/*/assets/lmui.js —"
                echo "a Core build does NOT touch the node's apps root. See docs/ui-panes-deploy.md."
                exit 1
                ;;
        esac
        ;;
    plugins)
        # First-party ext plugins ship INSIDE the package (core/data/mcp-plugins) and are
        # seeded + trusted by Core on every boot. This command is for inspecting that,
        # or re-running it after a hand grant. See docs/mcp-plugins-bundled.md.
        case "${2:-check}" in
            check)
                node "$CORE_DIR/scripts/sync-bundled-plugins.js" check
                ;;
            sync)
                node "$CORE_DIR/scripts/sync-bundled-plugins.js" sync
                ;;
            gen)
                # Extra args pass through, so `./core.sh plugins gen --from <upstream>/mcp-plugins`
                # re-vendors a mirror. A bare `gen` only verifies + reindexes.
                shift 2 2>/dev/null || shift $#
                node "$CORE_DIR/scripts/gen-bundled-plugins.js" "$@"
                ;;
            *)
                echo "Usage: $0 plugins [check|sync|gen]"
                echo ""
                echo "  check   Report which bundled plugins would be installed/updated (default)"
                echo "  sync    Install them now (Core also does this at boot)"
                echo "  gen     Verify the mirrors + regenerate bundled.json"
                echo "          gen --from <upstream>/mcp-plugins   re-vendor a mirror from its source repo"
                echo ""
                echo "  core/data/mcp-plugins/* are MIRRORS — never edit them here; fix the"
                echo "  upstream repo and re-vendor. See docs/mcp-plugins-bundled.md."
                exit 1
                ;;
        esac
        ;;
    logs)
        view_logs_cli "${2:-}"
        ;;
    hub)
        case "${2:-}" in
            start|connect)
                start_hub
                ;;
            stop|disconnect)
                stop_hub
                ;;
            restart)
                restart_hub
                ;;
            reconnect)
                reconnect_hub
                ;;
            status)
                show_hub_status
                ;;
            logs)
                if [ -f "$CORE_LOG" ]; then
                    echo -e "${BLUE}Hub Client Logs (from Core API log):${NC}"
                    grep -i '\[Hub' "$CORE_LOG" | tail -50
                else
                    echo -e "${YELLOW}No Core API log found${NC}"
                fi
                ;;
            *)
                echo "Usage: $0 hub [start|stop|restart|reconnect|status|logs]"
                echo ""
                echo "Hub Client commands:"
                echo "  start      - Connect to Hub (uses .env API key)"
                echo "  stop       - Disconnect from Hub (stops auto-reconnect)"
                echo "  restart    - Disconnect and reconnect Hub client"
                echo "  reconnect  - Reconnect Hub client (preserves state)"
                echo "  status     - Show detailed Hub connection status"
                echo "  logs       - Show recent Hub client log entries"
                echo ""
                echo "Configuration (.env):"
                echo "  TIER_AGENT_API_KEY    API key for hub authentication"
                echo "  TIER_AGENT_HUB_URL    Hub WebSocket URL (e.g. wss://hub.example.com)"
                echo ""
                echo "The Hub client auto-connects on Core API start and auto-reconnects"
                echo "on disconnect. Use 'restart' to force a clean reconnection."
                ;;
        esac
        ;;
    help|--help|-h)
        echo "Usage: $0 [command] [service] [options]"
        echo ""
        echo "Commands:"
        echo "  start [target]    Start service(s) (default: all)"
        echo "  stop [target]     Stop service(s) (default: all; non-kernel keeps lm-kernel alive)"
        echo "  restart [target]  Smart restart (default) or scoped restart"
        echo "  status [filter]   Show service status + microkernel components (--dev|--prod|--json)"
        echo "  build             Build Core (TypeScript)"
        echo "  pack              Build a prebuilt prod tarball (lm-assist-<ver>.tgz) for deploy/upgrade"
        echo "  deploy [--allow-dirty]  Pack THIS checkout and install it locally, then verify"
        echo "                    (refuses a dirty or behind-origin/main tree by default)"
        echo "  cleandata [-y]    Stop services and delete all lm-assist data (~/.lm-assist)"
        echo "  test              Test API endpoints"
        echo "  panes [check|sync]  Check/re-copy the pane shim in the node's apps root"
        echo "                    (a build does NOT deploy panes — see docs/ui-panes-deploy.md)"
        echo "  plugins [check|sync|gen]  Bundled ext plugins that ship in the package"
        echo "                    (Core seeds these at boot — see docs/mcp-plugins-bundled.md)"
        echo "  logs [service]    View service logs"
        echo "  hub [command]     Hub client management"
        echo "  help              Show this help"
        echo ""
        echo "Targets / Services:"
        echo "  smart          Auto-detect kernel vs non-kernel/web changes (default for restart)"
        echo "  non-kernel     Optional component workers + Web UI (preserves lm-kernel)"
        echo "  components     Optional component workers only (preserves lm-kernel & Web)"
        echo "  kernel (core)  Core API / lm-kernel Server (port $API_PORT)"
        echo "  web            Web Server (port $WEB_PORT)"
        echo "  hub            Hub Client (auto-starts with Core API)"
        echo "  all            All services (kernel + web; default for start/stop)"
        echo "  <component-id> Specific optional component (e.g. scheduler-mission)"
        echo ""
        echo "Lifecycle flags:"
        echo "  --dry-run         Preview smart/scoped restart actions without modifying services"
        echo "  --rebuild         Use /components/:id/rebuild before hot-swapping workers"
        echo "  --all-components  Include stopped optional components"
        echo "  --mode=kernel|legacy  Select launch mode for start/restart kernel"
        echo ""
        echo "Port allocation:"
        echo "  Dev  (./core.sh):        API=$API_PORT, Web=$WEB_PORT"
        echo "  Prod (lm-assist start):  API=3100, Web=3848"
        echo ""
        echo "Examples:"
        echo "  $0                     Interactive menu"
        echo "  $0 start               Start all services"
        echo "  $0 start non-kernel    Start always-on optional workers + Web"
        echo "  $0 start core          Start Core API / Kernel only"
        echo "  $0 start web           Start Web only"
        echo "  $0 stop non-kernel     Stop optional workers + Web (keep lm-kernel alive)"
        echo "  $0 stop                Stop all services"
        echo "  $0 restart             Smart restart (preserves lm-kernel if unchanged)"
        echo "  $0 restart --dry-run   Preview smart restart plan"
        echo "  $0 restart non-kernel  Hot-restart active workers + Web (keep lm-kernel)"
        echo "  $0 restart scheduler-mission  Hot-restart one optional component"
        echo "  $0 restart kernel      Force Core / lm-kernel restart"
        echo "  $0 restart all         Force full restart (Core + Web)"
        echo "  $0 status              Check status of all services + components"
        echo "  $0 status non-kernel   Show optional components only"
        echo "  $0 build               Build Core TypeScript"
        echo "  $0 cleandata           Delete all lm-assist data (double confirm)"
        echo "  $0 cleandata -y        Delete all lm-assist data (auto-confirm)"
        echo "  $0 test                Test API endpoints"
        echo "  $0 logs core           View Core API logs"
        echo "  $0 logs web            View Web logs"
        echo "  $0 logs hub            View Hub client logs"
        echo "  $0 hub start           Connect Hub Client"
        echo "  $0 hub status          Detailed Hub connection info"
        echo "  $0 hub logs            View Hub Client logs"
        echo ""
        echo "Without arguments, starts interactive menu."
        ;;
    "")
        main_loop
        ;;
    *)
        echo "Unknown command: $1"
        echo "Use '$0 help' for usage information"
        exit 1
        ;;
esac
