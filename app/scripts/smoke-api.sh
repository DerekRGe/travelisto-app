#!/usr/bin/env bash
# Smoke test for the worker API. Usage: BASE_URL=http://localhost:5301 [TRIAGE_TOKEN=...] bash scripts/smoke-api.sh
# Needs local dev (DEV_USER_EMAIL set, no COOKIE_DOMAIN: worker/dev.ts) and the seeded accounts (npm run db:local; src/test/seed-people.ts).
BASE="${BASE_URL:-http://localhost:5301}"
TOKEN="${TRIAGE_TOKEN:-dev-triage-token}"
fail=0
D=alex@example.com; E=blair@example.com; J=casey@example.com

# req USER METHOD PATH [JSON] -> sets BODY and CODE
req() {
  local u=$1 m=$2 p=$3 d=${4:-}
  local out
  if [ -n "$d" ]; then
    out=$(curl -s -w $'\n%{http_code}' -X "$m" -H "x-dev-user: $u" -H 'Content-Type: application/json' -d "$d" "$BASE$p")
  else
    out=$(curl -s -w $'\n%{http_code}' -X "$m" -H "x-dev-user: $u" "$BASE$p")
  fi
  CODE=${out##*$'\n'}; BODY=${out%$'\n'*}
}
expect() { # label expected_code
  if [ "$CODE" = "$2" ]; then echo "ok   $1 ($CODE)"; else echo "FAIL $1: expected $2 got $CODE: $BODY"; fail=1; fi
}
jget() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{let v=JSON.parse(s);for(const k of process.argv[1].split("."))v=v?.[k];console.log(v)})' "$1" <<<"$BODY"; }
tri() { # METHOD PATH [JSON] [auth header]
  local h=${4:-"Authorization: Bearer $TOKEN"}
  local out
  out=$(curl -s -w $'\n%{http_code}' -X "$1" -H "$h" -H 'Content-Type: application/json' ${3:+-d "$3"} "$BASE$2")
  CODE=${out##*$'\n'}; BODY=${out%$'\n'*}
}

req $D GET /api/health; expect health 200
req $D GET /api/me; expect "me alex" 200; [ "$(jget name)" = Alex ] || { echo "FAIL me name"; fail=1; }
req nobody@example.com GET /api/me; expect "unknown user 403" 403
req $E GET /api/me; [ "$(jget name)" = Blair ] || { echo "FAIL switch user"; fail=1; }

req $E POST /api/backlog '{"type":"restaurant","title":"Smoke hotpot","url":"https://example.com/x","body":"yum","city":"southgate","date":"2026-11-13"}'; expect "backlog create" 201
BL=$(jget id); echo "     id=$BL"
req $E POST /api/backlog '{"type":"nope","title":"x"}'; expect "backlog bad type" 400
req $E POST /api/backlog '{"type":"idea","title":"x","url":"javascript:alert(1)"}'; expect "backlog bad url" 400
req $E POST /api/backlog "{\"type\":\"idea\",\"title\":\"$(printf 'a%.0s' $(seq 201))\"}"; expect "backlog title too long" 400
req $E POST /api/backlog 'not json'; expect "backlog bad json" 400

req $J PATCH /api/backlog/$BL '{"status":"declined"}'; expect "patch by non-creator 403" 403
req $D PATCH /api/backlog/$BL '{"status":"triaging","resolution_note":"looking"}'; expect "patch by Alex" 200
req $E PATCH /api/backlog/$BL '{"status":"bogus"}'; expect "patch bad status" 400
req $E PATCH /api/backlog/bl-nonexist '{"status":"done"}'; expect "patch missing 404" 404
req $E DELETE /api/backlog/$BL; expect "delete non-new 409" 409
req $E POST /api/backlog '{"type":"idea","title":"To delete"}'; BL2=$(jget id)
req $D DELETE /api/backlog/$BL2; expect "delete by non-creator 403" 403
req $E DELETE /api/backlog/$BL2; expect "delete by creator" 200

req $D PUT /api/votes/smoke-hotel '{"value":2}'; expect "vote 2" 200
req $E PUT /api/votes/smoke-hotel '{"value":-1}'; expect "vote -1" 200
req $E PUT /api/votes/smoke-hotel '{"value":5}'; expect "vote invalid" 400
req $D GET /api/state; expect state 200
[ "$(node -e 'console.log(JSON.parse(process.argv[1]).votes.filter(v=>v.target_id==="smoke-hotel").length)' "$BODY")" = 2 ] || { echo "FAIL votes count"; fail=1; }
req $E PUT /api/votes/smoke-hotel '{"value":0}'; expect "vote clear" 200
req $D GET /api/state
[ "$(node -e 'console.log(JSON.parse(process.argv[1]).votes.filter(v=>v.target_id==="smoke-hotel").length)' "$BODY")" = 1 ] || { echo "FAIL vote clear"; fail=1; }

req $E POST /api/comments '{"target_id":"smoke-hotel","body":"nice"}'; expect "comment create" 201; CM=$(jget id)
req $E POST /api/comments '{"target_id":"smoke-hotel","body":""}'; expect "comment empty" 400
req $D DELETE /api/comments/$CM; expect "comment delete non-author 403" 403
req $E DELETE /api/comments/$CM; expect "comment delete author" 200
req $E DELETE /api/comments/$CM; expect "comment delete again 404" 404
req $J POST /api/comments '{"target_id":"smoke-hotel","body":"for triage"}'; expect "comment 2" 201

req $J PUT /api/approvals/cs-smoke '{"decision":"approve"}'; expect "approval" 200
req $J PUT /api/approvals/cs-smoke '{"decision":"changes","note":"hmm"}'; expect "approval update" 200
req $J PUT /api/approvals/cs-smoke '{"decision":"maybe"}'; expect "approval invalid" 400

req $J POST /api/bookings '{"target_id":"smoke-hotel","provider":"Trip.com","confirmation_ref":"ABC123","cost":450.5,"currency":"NZD"}'; expect "booking" 201; BK=$(jget id)
req $J POST /api/bookings '{"target_id":"smoke-hotel","currency":"EUR"}'; expect "booking bad currency" 400

req $J PUT /api/checklist '{"item_id":"visa#abc","done":true}'; expect "checklist" 200
[ "$(jget done)" = true ] || { echo "FAIL checklist bool"; fail=1; }
req $J GET /api/state
[ "$(node -e 'console.log(JSON.parse(process.argv[1]).checklist[0].done===true)' "$BODY")" = true ] || { echo "FAIL state checklist bool"; fail=1; }

# triage
tri GET /api/triage/pending "" "Authorization: Bearer wrong"; expect "triage bad token 401" 401
tri GET /api/triage/pending "" "X-None: 1"; expect "triage no token 401" 401
req $D GET /api/triage/pending; expect "triage with dev-user header only 401" 401
tri GET /api/triage/pending; expect "triage pending" 200
node -e 'const p=JSON.parse(process.argv[1]);if(!p.backlog.some(b=>b.id===process.argv[2])||!p.bookings.some(b=>b.id===process.argv[3])){process.exit(1)}' "$BODY" "$BL" "$BK" || { echo "FAIL pending contents"; fail=1; }
tri POST /api/triage/ack "{\"backlog\":[{\"id\":\"$BL\",\"status\":\"in-changeset\",\"changeset_id\":\"cs-smoke\",\"resolution_note\":\"planned\"}],\"bookings_synced\":[\"$BK\"]}"; expect "triage ack" 200
tri GET /api/triage/pending
node -e 'const p=JSON.parse(process.argv[1]);if(p.backlog.some(b=>b.id===process.argv[2])||p.bookings.some(b=>b.id===process.argv[3])){process.exit(1)}' "$BODY" "$BL" "$BK" || { echo "FAIL pending after ack"; fail=1; }
tri POST /api/triage/ack '{"backlog":[{"id":"x","status":"nope"}]}'; expect "triage ack invalid" 400

[ $fail = 0 ] && echo "ALL OK" || { echo "SOME FAILED"; exit 1; }
