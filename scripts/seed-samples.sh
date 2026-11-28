#!/usr/bin/env bash
# Builds a small world to try "Videos left out for their size" by hand: a movie library, a series
# library and a downloads folder, each holding a video far smaller than its siblings, and the
# cases that must NOT be skipped. Plain bytes, no video: the matcher only reads names, and the sizes
# are what the rule compares (under 5 % of the largest video of the folder, under 256 MiB).
#
#   make seed-samples               # then follow what it prints
#
# Idempotent: what exists is left alone. KINOSHELF_WORK moves it (default: <repo>/.work).
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
base="${KINOSHELF_WORK:-$root/.work}/seed-samples"
films="$base/library/films"
shows="$base/library/series"
downloads="$base/downloads"
config="$base/config"

# `fill <path> <bytes>`: a file of that size, created once.
fill() {
  [ -e "$1" ] || { mkdir -p "$(dirname "$1")"; head -c "$2" /dev/zero >"$1"; }
}

big=20000     # a "feature"
small=300     # 1.5 % of it: left out
close=15000   # 75 % of it: kept

# Movie library: a trailer with an ordinary name beside the film (left out, told).
fill "$films/Dune (2021) {tmdb-438631}/Dune (2021) {tmdb-438631}.mkv" $big
fill "$films/Dune (2021) {tmdb-438631}/Dune.Official.Trailer.mkv" $small
# A sample by name: left out too, but silently (the old rule).
fill "$films/Alien (1979) {tmdb-348}/Alien (1979) {tmdb-348}.mkv" $big
fill "$films/Alien (1979) {tmdb-348}/Alien.1979.sample.mkv" $small
# A lone small file is never judged: it has no sibling to be compared with.
fill "$films/Short (2020)/Short.Film.2020.mkv" $small
# Two versions of similar sizes: both kept.
fill "$films/The Matrix (1999) {tmdb-603}/The Matrix (1999) {tmdb-603} - 1080p.mkv" $big
fill "$films/The Matrix (1999) {tmdb-603}/The Matrix (1999) {tmdb-603} - 2160p.mkv" $close

# Series library: an extra far smaller than the episodes (left out), the episodes kept.
fill "$shows/Severance (2022) {tmdb-95396}/Season 01/Severance (2022) - s01e01.mkv" $big
fill "$shows/Severance (2022) {tmdb-95396}/Season 01/Severance (2022) - s01e02.mkv" $big
fill "$shows/Severance (2022) {tmdb-95396}/Season 01/Severance.Behind.The.Scenes.mkv" $small

# Downloads (an arrival folder): loose files are separate releases, never compared with each other.
fill "$downloads/Blade.Runner.2049.2017.1080p-BIG.mkv" $big
fill "$downloads/Dune.Part.Two.2024.1080p-LOOSE-SMALL.mkv" $small
# A release folder with its own sample under an ordinary name.
fill "$downloads/Oppenheimer.2023.1080p-RELEASE/Oppenheimer.2023.1080p.mkv" $big
fill "$downloads/Oppenheimer.2023.1080p-RELEASE/Oppenheimer.Teaser.mkv" $small

mkdir -p "$config"
[ -e "$config/config.yaml" ] || cat >"$config/config.yaml" <<YAML
naming: with-id
metadata: none
libraries:
  - id: films
    name: Films
    type: movie
    source: $films
  - id: series
    name: Series
    type: series
    source: $shows
  - id: downloads
    name: Downloads
    into:
      movie: films
      series: series
    source: $downloads
YAML

cat <<TEXT
Seed ready in $base

Start the server on it (a TMDB key is needed, TMDB_API_KEY in .env):

  KINOSHELF_CONFIG_DIR=$config KINOSHELF_API_KEY=<at least 32 characters> make dev-server

Then scan the two libraries (Libraries > Films > scan, Series > scan), analyse the arrivals
(Arrivals > "Analyse everything again") and look at:

  Films page      a note "left out 1 video(s)" (Dune.Official.Trailer.mkv), a link to the job
  Series page     a note for Severance.Behind.The.Scenes.mkv
  History         the Downloads analysis lists Oppenheimer.Teaser.mkv (tick "Show every analysis")
  The job's page  (History, or the note's link) lists each file with its size against the largest
  System > Logs   one "Left out a video far smaller..." line per file (component scan)

What must NOT be left out or reported:

  Alien ...sample.mkv     skipped by name, silently (the old rule)
  Short.Film.2020.mkv     alone in its folder
  The Matrix 2160p        75 % of the 1080p one: a version, not a sample
  Dune.Part.Two ...LOOSE  a loose file of the arrival folder, never compared with Blade Runner

Start over with: rm -r $base
TEXT
