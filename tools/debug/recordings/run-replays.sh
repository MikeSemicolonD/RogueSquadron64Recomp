#!/usr/bin/env bash
# Linux twin of run-replays.ps1: replay every mission-start (rs64-ls) recording under a folder and compare each against its .hash baseline; skips recordings without a baseline and co-op baselines (*_coop.rec).
# Usage: bash tools/debug/recordings/run-replays.sh [--tag replays] [--recordings tools/debug/recordings] [--binary build/Release/RogueSquadron64Recomp] [--timeout 900] [--speed 4]
set -uo pipefail
tag=replays
recordings=tools/debug/recordings
binary=build/Release/RogueSquadron64Recomp
timeout_s=900
speed=4

while [ $# -gt 0 ]; do
    case "$1" in
        --tag) tag="$2" ;;
        --recordings) recordings="$2" ;;
        --binary) binary="$2" ;;
        --timeout) timeout_s="$2" ;;
        --speed) speed="$2" ;;
        *) echo "unknown option $1" >&2; exit 2 ;;
    esac
    shift 2
done

[ -x "$binary" ] || { echo "Binary not found: $binary" >&2; exit 1; }
exe="$(realpath "$binary")"
out_dir="$PWD/logs/lockstep/$tag"
mkdir -p "$out_dir"
compare="$(dirname "$(realpath "$0")")/compare_hashes.py"
csv="$out_dir/summary.csv"
echo '"Recording","Outcome","Detail","WallSec"' > "$csv"
total=0
pass=0

while IFS= read -r rec; do
    head -n1 "$rec" | grep -q '^rs64-ls ' || continue
    name="$(basename "$rec" .rec)"
    [[ "$name" == *_coop ]] && continue
    [ -f "$rec.hash" ] || continue
    level="$(head -n20 "$rec" | tr -d '\r' | sed -n 's/^level=\([0-9]*\)$/\1/p' | head -n1)"
    craft="$(head -n20 "$rec" | tr -d '\r' | sed -n 's/^craft=\([0-9]*\)$/\1/p' | head -n1)"
    total=$((total + 1))

    if [ -z "$level" ] || [ -z "$craft" ]; then
        echo "[$name] BAD-HEADER"
        echo "\"$name\",\"BAD-HEADER\",\"\",\"0\"" >> "$csv"
        continue
    fi

    rec_abs="$(realpath "$rec")"
    hash_out="$out_dir/$name.replay.hash"
    log="$out_dir/$name.log"
    rm -f "$hash_out"
    printf '[%s] level %s craft %s ...' "$name" "$level" "$craft"
    start=$(date +%s%N)
    (cd "$(dirname "$exe")" && ROGUESQ_BOOT_TARGET="level:$level,$craft" ROGUESQ_FAKE_CONTROLLER=1 ROGUESQ_AUDIO_GAIN=0 ROGUESQ_HIDE_WINDOW=1 \
        ROGUESQ_SPEED="$speed" ROGUESQ_LS_REPLAY="$rec_abs" ROGUESQ_LS_HASH_OUT="$hash_out" \
        timeout -k 5 "$timeout_s" "$exe" > "$log.stdout" 2> "$log")
    code=$?
    tenths=$((($(date +%s%N) - start) / 100000000))
    wall="$((tenths / 10)).$((tenths % 10))"
    outcome=TIMEOUT
    detail=""

    if [ "$code" -ne 124 ] && [ "$code" -ne 137 ]; then
        detail="$(python3 "$compare" "$rec.hash" "$hash_out")"

        case $? in
            0) outcome=PASS; pass=$((pass + 1)) ;;
            1) outcome=DIVERGED ;;
            *) outcome=NO-OUTPUT ;;
        esac
    fi

    echo " $outcome $detail"
    echo "\"$name\",\"$outcome\",\"${detail//\"/\'}\",\"$wall\"" >> "$csv"
done < <(find "$recordings" -name '*.rec' | sort)

echo "PASS $pass / $total   CSV: $csv"
[ "$pass" -eq "$total" ]
