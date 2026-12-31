#!/usr/bin/env bash
# Puts the cold judge template and the shop on their Sprites. Safe to run again.
#   tools/deploy.sh            deploy both
#   ENGRAVE=clerk tools/deploy.sh  what DeepSeek may write: off (written lines only), clerk
#     (the clerk's line only, the default), both (award and clerk's line). If it refuses or is slow, written lines.
#   LOG_HEADER_NAMES=1 tools/deploy.sh  log request header names on / (never values); off by default
# Ships the committed HEAD (git archive into a temp folder), never the working tree, so another
# worker's unfinished edits cannot reach the Sprites. Uncommitted changes in shipped files get a warning.
# Uses the saved Fly login through flyctl. Handles no token. Creates nothing on Fly except
# checkpoints of coldjudge, and never changes URL settings (the owner made the shop public by hand;
# coldjudge must stay private, and the script stops if it is not).
set -euo pipefail

ORG=safwaan-uddin
JUDGE=coldjudge
SHOP=participationtrophy
GITHUB_CONNECTION=R5hurByTqtNkFyd1m8q8oQ     # ids, not secrets (research/spike.md)
PINECONE_CONNECTION=NX6AdLmeQv5jKBxHhB69EQ   # id, not a secret; index loaded by tools/pinecone-load.mjs
DEEPSEEK_CONNECTION=${DEEPSEEK_CONNECTION-8YeuF_lR33Uimp9gkw87xw}
ENGRAVE=${ENGRAVE:-clerk}          # off | clerk | both
DATA_DIR=/home/sprite/shopdata               # outside the code folder, survives redeploys
# The one header the Sprite URL proxy sets for the visitor's address. fly-client-ip was seen on a
# real signed-in request on 31 Dec (one entry, not the socket address). The shop believes only its
# last entry. Still to prove once the URL is public: that the proxy overwrites a copy a visitor sends.
CLIENT_IP_HEADER=${CLIENT_IP_HEADER:-fly-client-ip}
LOG_HEADER_NAMES=${LOG_HEADER_NAMES:-0}
SHOP_EXPOSURE=${SHOP_EXPOSURE:-public}        # what the shop's http service must be after deploy

root=$(cd "$(dirname "$0")/.." && pwd)
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
on() { local s=$1; shift; fly sprites exec -o "$ORG" -s "$s" --no-port-forward -- "$@"; }
push() { fly sprites file push -o "$ORG" -s "$1" -r -p "$2" "$3" >/dev/null; }
say() { printf '== %s\n' "$*" >&2; }

# ---------- what ships: HEAD only ----------
SHIP=(judge/visit.mjs judge/urlcheck.mjs judge/textcheck.mjs judge/package.json judge/run.sh public src data package.json)
head=$(git -C "$root" rev-parse --short HEAD)
dirty=$(git -C "$root" status --porcelain --untracked-files=all -- "${SHIP[@]}")
if [ -n "$dirty" ]; then
  say "WARNING: these shipped files differ from HEAD and will NOT be deployed (HEAD $head is):"
  printf '%s\n' "$dirty" | sed 's/^/   /' >&2
fi
src="$stage/head"; mkdir -p "$src"
git -C "$root" archive HEAD -- "${SHIP[@]}" | tar -x -C "$src"
say "shipping HEAD $head"

# ---------- a. the judge template ----------
mkdir -p "$stage/judge"
cp "$src"/judge/{visit.mjs,urlcheck.mjs,textcheck.mjs,package.json,run.sh} "$stage/judge/"
hash=$(cd "$stage/judge" && shasum -a 256 visit.mjs urlcheck.mjs textcheck.mjs package.json run.sh | shasum -a 256 | cut -c1-16)
recorded=$(on "$JUDGE" sh -c 'cat /home/sprite/.judge-deployed 2>/dev/null || true')
ckpts=$(fly sprites checkpoint list -o "$ORG" -s "$JUDGE" --json)
CKPT=""
if [ "${recorded%% *}" = "$hash" ] && printf '%s' "$ckpts" | node -e 'const l=JSON.parse(require("fs").readFileSync(0,"utf8"));process.exit(l.some(c=>c.id===process.argv[1])?0:1)' "${recorded#* }"; then
  CKPT=${recorded#* }
  say "judge unchanged, keeping checkpoint $CKPT"
else
  say "copying the judge to $JUDGE"
  on "$JUDGE" sudo -n rm -rf /tmp/judge-new
  push "$JUDGE" "$stage/judge/" /tmp/judge-new/
  on "$JUDGE" sh -c 'set -e; sudo -n chown -R sprite:sprite /tmp/judge-new; chmod 755 /tmp/judge-new/run.sh
    cp /tmp/judge-new/* /home/sprite/judge/; rm -rf /tmp/judge-new
    cd /home/sprite/judge; test "$(node -p "require(\"playwright/package.json\").version")" = "$(node -p "require(\"./package.json\").dependencies.playwright")"
    command -v certutil >/dev/null'
  say "one real visit inside $JUDGE"
  out=$(on "$JUDGE" /home/sprite/judge/run.sh https://example.com)
  printf '%s' "$out" | node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8").trim().split("\n").at(-1));
    if(r.status!==200||!(r.shots||[]).length){console.error("visit check failed:",JSON.stringify({status:r.status,errors:r.errors}));process.exit(1)}
    console.error("visit check ok: status",r.status,"shots",r.shots.length)'
  on "$JUDGE" sh -c 'test -s /tmp/visit/desktop.jpg && rm -rf /tmp/visit'
  say "checkpointing $JUDGE"
  fly sprites checkpoint create -o "$ORG" -s "$JUDGE" --comment "judge $hash" >/dev/null
  CKPT=$(fly sprites checkpoint list -o "$ORG" -s "$JUDGE" --json | node -e 'const l=JSON.parse(require("fs").readFileSync(0,"utf8")).filter(c=>c.comment===process.argv[1]).sort((a,b)=>b.create_time.localeCompare(a.create_time));if(!l.length)process.exit(1);console.log(l[0].id)' "judge $hash")
  on "$JUDGE" sh -c "printf '%s %s\n' '$hash' '$CKPT' > /home/sprite/.judge-deployed"
  say "new checkpoint $CKPT"
fi

# ---------- b. the shop ----------
say "checking Node on $SHOP"
on "$SHOP" node -e 'require("node:sqlite"); if (+process.versions.node.split(".")[0] < 22) process.exit(1)'
mkdir -p "$stage/shop/judge"
cp -R "$src/public" "$src/src" "$src/data" "$src/package.json" "$stage/shop/"
cp "$src"/judge/{urlcheck.mjs,textcheck.mjs} "$stage/shop/judge/"
say "copying the shop to $SHOP"
on "$SHOP" sudo -n rm -rf /home/sprite/shop.new
push "$SHOP" "$stage/shop/" /home/sprite/shop.new/
on "$SHOP" sh -c "set -e; sudo -n chown -R sprite:sprite /home/sprite/shop.new; cd /home/sprite
  rm -rf shop.old; if [ -d shop ]; then mv shop shop.old; fi; mv shop.new shop; rm -rf shop.old
  mkdir -p '$DATA_DIR'; chmod 700 '$DATA_DIR'"

# ---------- c. the service ----------
NODE=$(on "$SHOP" sh -lc 'command -v node')
say "registering the http service (judge checkpoint $CKPT, engrave $ENGRAVE)"
fly sprites services register -o "$ORG" -s "$SHOP" http --port 8080 --protocol http --restart always \
  --cwd /home/sprite/shop --description "Participation Trophy shop" \
  -e JUDGE_DRIVER=sprites -e "JUDGE_CHECKPOINT=$CKPT" -e "DATA_DIR=$DATA_DIR" \
  -e "GITHUB_CONNECTION=$GITHUB_CONNECTION" -e "DEEPSEEK_CONNECTION=$DEEPSEEK_CONNECTION" -e "ENGRAVE=$ENGRAVE" -e "PINECONE_CONNECTION=$PINECONE_CONNECTION" -e "CLIENT_IP_HEADER=$CLIENT_IP_HEADER" -e "LOG_HEADER_NAMES=$LOG_HEADER_NAMES" \
  -- "$NODE" src/server.mjs >/dev/null
fly sprites services restart -o "$ORG" -s "$SHOP" http >/dev/null
exposure=$(fly sprites services status -o "$ORG" -s "$SHOP" http --json | node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).data.exposure')
# The owner made the shop public on 31 Dec; the judge template must never be.
[ "$exposure" = "$SHOP_EXPOSURE" ] || { echo "the shop's exposure is $exposure, expected $SHOP_EXPOSURE" >&2; exit 1; }
judge_auth=$(fly sprites api -o "$ORG" "/v1/sprites/$JUDGE" 2>/dev/null | node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).url_settings.auth')
[ "$judge_auth" = sprite ] || { echo "$JUDGE is not private (url auth: $judge_auth)" >&2; exit 1; }
on "$SHOP" sh -c 'for i in $(seq 1 30); do curl -fsS localhost:8080/api/proof && exit 0; sleep 1; done; exit 1' >&2
echo >&2
say "deployed HEAD $head: judge checkpoint $CKPT ($JUDGE private), shop exposure $exposure, LOG_HEADER_NAMES=$LOG_HEADER_NAMES"
