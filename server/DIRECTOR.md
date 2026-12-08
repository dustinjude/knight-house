# The Consequence Director

The director is the drama and group-chat engine for Knight House. It keeps the social state of the
38-character cast (who trusts whom, who is into whom, who heard what), runs a night out as a sequence
of **beats** drawn from data, and turns every beat into narration, group-chat messages, feed posts,
choices for the player, and ripple events for the game.

It is offline and deterministic: the same save and the same inputs give the same night. There is no
network call in it. A language model can later rewrite its lines through one seam (see "Writer seam"),
but nothing here needs one.

This file is the contract. Engine code, scenario data and the web apps are all written against it.
If the code has to differ, change this file in the same commit.

## Files

| Path | What |
|---|---|
| `server/director-core.mjs` | Public entry. Pure ES module: no `node:` imports, no `Date.now()`, no `Math.random()`, so it also loads in a browser. Internals may live in `server/director/*.mjs`. |
| `server/content-loader.mjs` | Node only. `loadAll(rootDir?)` and `loadAllSync(rootDir?)` read `data/cast_seed.json` and `data/scenarios/**` from disk and return `{ cast, content, sources }`. Packs are the `*.json` files directly in `packs/`, in file-name order; a file whose name starts with `_` is skipped. `sources` names the file each piece came from, for tools. If any file is missing or is not JSON, one `ContentLoadError` is thrown naming every such file. |
| `server/director-server.mjs` | HTTP + SSE host for one save, serves `web/`. (Separate task.) |
| `server/test/*.test.mjs` | `node --test "server/test/*.test.mjs"` |
| `server/README.md` | How to run the tests and the validator, and a short example of driving the engine from Node. |
| `tools/director/validate-content.mjs` | CLI over `validateContent`: counts (packs, beats per pack, choices, lines), then errors and warnings grouped by file, then a one-line result. Exit 1 on errors, 2 when it could not run. `--quiet` prints only errors and the result. `--pack <id>` reports on one pack and takes its exit code from that pack alone (plus any issue whose path names no file). `--simulate N` also plays every scenario pack N times, over one save per eligible player with random (seeded) choices and replies, visiting each of the pack's dated specials with `jumpTo`, and then walks one or two saves through the whole calendar. Per pack it reports runs, beats per night, the ten most common beats, every beat that never fired with the likely reason (phase, `when`, the role that could not be cast, or never drawn), thrown errors with seed and player, text with a brace, `undefined`, `NaN` or a gendered word, a sober driver who has been drinking (see "Validator"), and how often each ripple tag was raised and answered. A thrown error or bad text makes the exit code 1. `--samples K` (with `--simulate`) prints K random rendered lines per pack to read for tone; `--strip-tags` (with `--simulate`) plays with every tag removed from the cast in memory, to check that a night is full without the beats that lean on a tag. |
| `data/scenarios/README.md` | For pack writers: the workflow (copy `house_party.json`, validate, simulate), common mistakes, the voice, the ground rules as a checklist. |
| `data/cast_seed.json` | The cast. One copy for the game, the director and the tools. |
| `data/scenarios/venues.json` | Places. |
| `data/scenarios/calendar.json` | School year, weekly rhythm, dated specials. |
| `data/scenarios/reactions.json` | Rules for `react(event)`. |
| `data/scenarios/lines.json` | Generic line tables (gossip, RSVPs, free-text replies, feed comments). |
| `data/scenarios/packs/*.json` | Scenario packs: one file per night out, plus overlay and ambient packs. |

## Ground rules for everything the director says

The cast are real people, named by first name, in a private game. The engine and all content hold to
these, and the validator enforces what it can.

1. **People act like themselves because the cast seed says so.** Content never targets a person by
   id. Roles are filled by filters over traits and tags (present, resident, a `stoner`, reckless enough,
   has beef with A). What the owner has told us about a person lives in the cast seed (`lore`, `tags`,
   `traits`, `friendLinks`); where the seed is silent, traits are rolled per save and the person has no
   tags. The only structural roles are the house owner, the host, the group bridge, the pet, family
   links, seed partner links, seed friend links and "namesakes" (people who share a first name).
2. **No gendered words for cast members.** Names, "they/them/their", "partner". The validator rejects
   `he, she, him, her, his, hers, himself, herself, boyfriend, girlfriend` as whole words in any text,
   and the ways they get typed or worn as a role: `boyfriends, girlfriends, bf, gf, hes, shes, wingman,
   wingwoman` (`GENDERED_WORDS`). A role anyone can fill takes a neutral word ("hype person", "the bad
   cop").
3. **The player never acts or speaks on their own.** Narration addresses the player as "you" and only
   describes what happens around or to them. Anything the player does comes from a choice option, a
   chat reply or a phone action. The engine never changes who the player is attracted to, and never
   changes the player's relationship status, outside an option the player picked. What other people
   feel is theirs: someone can get a crush on the player, or end up with beef with the player, on
   their own numbers (the automatic half of "Status"), and the memory says it from their side
   ("Ivy has a thing for you").
4. **Romance guards.** Never between family. Never involving the pet. A protected couple (every seed
   partner link by default) cannot be broken up and nobody else can become attracted to either of them.
   Nobody starts dating or talking to someone while dating a third person. `social.noRomanceIds` and
   `social.noRomancePairs` in the cast seed remove people or pairs from romance entirely.
5. **Rating: adults, uncensored.** This is a friend group in their twenties talking the way they
   talk. Swearing, crude jokes, roasting each other, drinking, weed (the night often ends in a smoke
   circle in the garage), hookups talked about the next morning, arguments, noise complaints and bad
   decisions are all in, and chat should not read as cleaned up. Still out, because these are real
   people: explicit sexual description (what happens behind a closed door stays there; the group
   chat can speculate), slurs, anything that reads as harassment or coercion, drugs harder than
   weed, violence beyond a shove that gets broken up, and driving after drinking or smoking: there
   is a sober driver or a rideshare, always. The test for a joke is whether these friends would say
   it to each other's faces.
6. **Real places are fine, real people outside the cast are not.** UCF, the Bounce House, Memory
   Mall, Knight's Pub, Lazy Moon, Wall St. Plaza, Orange Ave, Lake Eola, Cocoa Beach Pier, Wekiwa
   Springs, SR-528 and EDC Orlando (at Tinker Field) are used by name. No celebrities, no named
   fraternities or sororities, no real DJs, artists or bands, no real song titles.
7. **Phone apps are generic.** "Chat", "Feed", "Stories", "Invites". No real app names in text.

## Determinism

`state.rng` is a 32-bit integer advanced by mulberry32. Every random draw goes through it. Baselines
that must not depend on call order (rolled traits, initial trust between two people, a message's text
style, who answers an invite and when, who likes a post) come from `hash32(seed, ...keys)` instead.
State is plain JSON: `JSON.parse(JSON.stringify(state))` must behave identically to the original.

## Cast seed additions

Optional, all validated by `data/cast_seed.schema.json` and `tools/cast/validate-cast.mjs`:

```json
"characters": [{
  "lore": "What the owner said about this person, in the owner's words. Never shown in game. Writers read it.",
  "tags": ["gamer", "film_buff", "stoner"],
  "traits": { "reckless": 70, "social": 80, "chatty": 85 },
  "textStyle": "caps",
  "friendLinks": [{ "id": "dustin", "over": "hip hop and music" }]
}],
"house": { "petKind": "Lab" },
"social": {
  "protectedCouples": [["kelsey", "taran"]],
  "noRomanceIds": [],
  "noRomancePairs": []
}
```

**Traits** are `reckless, loyalty, social, petty, romantic, chill, chatty`, each 0-100. A trait given
in the seed wins. `recklessLevel` and `loyaltyBaseline` count as given only when they are not 50.
Every other trait is rolled per save in 25-85. `chatty` is how much someone talks and texts: it
weights who answers the player's free text, who comments on posts, and who is drawn for a role that
sends a chat line (see `pick`), and writers filter on it (`where: { "notTag": "quiet" }` keeps a
talkative line away from someone the seed says does not say much).

**Tags** are short labels content can filter on (`where: { "tag": "stoner" }`). They are how people
act like themselves without content naming them. A person with no tags is simply never picked for a
tag-filtered role. The vocabulary writers may rely on:

`stoner, gamer, film_buff, music_head, hip_hop, raver, concert_goer, sports_fan, adventurer, traveler,
outdoorsy, climber, cyclist, hippie, free_spirit, flirt, shy, laid_back, high_energy, immature, quiet,
shot_maker, always_out, down_for_anything, easygoing`

The validator warns when content uses a tag nobody in the cast has (the beat can never fire) and
errors on a tag outside this list that nobody has. Beats that lean on a tag need a fallback elsewhere
in the pack, so a night still works if the seed changes.

`textStyle` is one of `lower, proper, caps, emoji, dry, stretch`, rolled when absent.
`friendLinks` are real friendships: the pair starts at trust 80-88 and matches `rel: { "bond": true }`.
`house.petKind` renders as `{pet.kind}` ("Lab"). If `social.protectedCouples` is absent, every
`relationshipLinks` entry with `relation: "partner"` is a protected couple. The romance guards win
over a couple in the seed: a partner link or protected couple that is family, has the pet in it, or
is out of romance (`noRomanceIds`, `noRomancePairs`) does not start out dating and is not protected.
`validate-cast.mjs` refuses a seed whose partners or protected couples are out of romance.

## State

```js
state = {
  version: 1, seed, rng,
  playerId,
  clock: { day, minutes },        // day = days since calendar.startDate. Slots: 600 morning, 840 afternoon, 1080 evening, 1260 night.
                                  // During a night out, minutes may pass 1440 (1500 = 1:00 AM, still "tonight").
  world: { houseHeat, partyEnergy, campusRep, mess, drama },   // each 0-100
  chars: { [id]: { traits: {...}, textStyle, mood, drunk, energy } },
  pairs: { "a|b": { trust, tension, attr: { [a]: n, [b]: n }, status, since, seen? } },   // key = the two ids sorted, joined by "|". Created on first touch.
  memories: [{ id, day, text, who: [ids], tags: [..], weight }],
  rumors:   [{ id, text, about: [ids], valence, juicy, origin: { beatId, scenarioId, day }, knownBy: { [id]: { from, day } }, distortedFrom }],
  threads:  { [threadId]: { id, name, kind, members: [ids], messages: [...], unread } },
  feed:     [{ id, from, kind, caption, scene, with: [ids], t, likes: [ids], comments: [{ from, text }], seen, boost? }],
  moments:  [{ id, caption, about: [ids], risk, scenarioId, day, posted }],
  scenario: null | { runId, id, venueId, present: [ids], phaseIndex, beatsLeft, beatCount, fired: { [beatId]: n }, flags: {}, queue: [...], choice: null | {...}, minis: [...], energyPeak, startDay },
  party:    null | { id, plan, rsvps: { [id]: { answer, reason, about } }, approval: null | { answer, text, conditions },
                     status: 'planned' | 'refused', slots, threadId },
  offers:   [{ scenarioId, untilDay }],        // one-off offers put on the menu by an `offer` effect
  seq,                                         // counter behind every generated id (messages, rumours, memories, runs)
  cooldowns: { [beatId]: dayUntil },
  clashes?: { "a|b": day },                   // the day gossip last raised Event.CrossGroupClash for a pair (see "Gossip")
  dayTrust?: { [charId]: trust },              // player's trust at morning rollover, so base=small attendance holds all day
  playerTones: { [tone]: count },
  lastNight: null | { scenarioId, title, highlights: [text], statusChanges: [...], rumorIds: [...], world: {...} },
  log: [{ day, minutes, kind, text }]        // capped at 300
}
```

**World.** `houseHeat` is how close the house is to trouble (neighbours, a noise complaint, the owner's
patience). It only rises while a scenario runs at a venue of kind `house` (half as fast on a night
the planner started with the neighbors warned), and cools 8 a day.
`partyEnergy` belongs to the running scenario (set from the scenario's `energyStart`, default 40; 0
when nothing is running; it sags 2 per beat on its own). `campusRep` is slow and persistent. `mess` is
the state of the house. `drama` is how much is going on: it rises with tension and rumours, cools 5 a
day, and makes beats tagged `drama` more likely.

**Characters.** `mood` is one of `chill, happy, hyped, flirty, proud, amused, anxious, annoyed, salty,
sad, wasted, tired`. `drunk` and `energy` are 0-100, reset each morning (`drunk` 0, `energy` 80). In
scenarios of kind `party, bar, club, tailgate, holiday, festival, spring_break`, each present human's
`drunk` rises a little every beat, faster with `reckless`, and `energy` falls. Two people's `drunk`
never rises on its own: the player's, and tonight's sober driver's (whoever holds the prop `ride`,
see "Engine notes").

**Pairs.** `trust` and `tension` are shared by the two. `attr[x]` is how attracted x is to the other.
Baselines, from `hash32`: a seed friend link trust 80-88; same group trust 48-66, across groups 28-44, the bridge with anyone 50-66,
two residents +8, family 85-92 with tension 0, a seed partner link trust 88, both `attr` 90, status
`dating`, a seed `"exes"` `relationshipLinks` entry trust 68-78, both `attr` 55-70, status `exes`.
Everything else starts at tension 0-12 and `attr` 5-35 (0 where romance is not allowed).
Pairs with the pet only have `trust`.

**Status.** One of `none, crush, talking, dating, exes, beef`.

- Automatic: `none → crush` when either `attr` reaches 60 and romance is allowed; `crush → none` when
  both fall under 40; `none|crush → beef` when tension reaches 70; `beef → none` when tension falls to
  35 or less (a memory "squashed it" is recorded).
- By a `status` effect only: `talking`, `dating`, `exes` (and `none` to end talking). Guards apply
  (ground rules 3 and 4). A refused effect does nothing and is not an error.
- Protected couples stay `dating`; tension changes to them are halved and capped at 60.

Every status change emits a `status` output and a memory.

**Daily drift** (in `nextDay`): tension −3 (−1 while `beef`), `attr` −1 unless dating or talking,
trust moves 1 toward its baseline, `houseHeat` −8, `drama` −5, `mess` −5 if any resident has
`chill` under 40.

## Content

`content = { venues: [...], calendar: {...}, reactions: {...}, lines: {...}, packs: [...] }`

### Venues

```json
{ "id": "knight_house", "name": "the house", "kind": "house", "area": "east_orlando",
  "spots": ["garage", "kitchen", "living room", "lanai", "pool deck", "firepit", "movie room"],
  "palette": ["#ff3d9a", "#2de2e6"], "emoji": "🏠", "ueLevel": "L_KnightHouse" }
```

`kind` is `house, bar, club, street, stadium, campus, festival, beach, springs, road, rental`.
`{venue}` renders `name`, so write names that read mid-sentence ("the house", "Knight's Pub").
`spots` are written without an article, so `{spot}` reads after "at the" or "by the" ("back bar",
"line outside").

Venue ids in `venues.json`: `knight_house, knights_pub, lazy_moon, campus_dive, sports_bar,
memory_mall_tailgate, bounce_house, ucf_campus, wall_st_plaza, orange_ave, downtown_club,
concert_venue, warehouse_rave, lake_eola, pool_bar, brunch_spot, late_night_tacos, tinker_field`
(EDC), `festival_grounds, wekiwa_springs, cocoa_beach_pier, cocoa_beach_house, sr_528, i4_west,
tampa_away_stadium, parade_route`.

### Calendar

```json
{ "startDate": "2025-08-18", "endDate": "2026-05-10",
  "weekly": [{ "weekday": "thu", "tags": ["bar_night"] }],
  "dates":  [{ "date": "2025-10-31", "tags": ["halloween"], "label": "Halloween" }],
  "ranges": [{ "from": "2026-03-14", "to": "2026-03-22", "tags": ["spring_break"], "label": "Spring Break" }] }
```

A day's tags are the union of its weekly, dated and range tags, plus `any`. Weekdays are
`mon tue wed thu fri sat sun`. Dates are real calendar dates, so weekdays come out right.

Tags in `calendar.json`. Weekly: `quiet_night` (mon), `taco_tuesday`, `karaoke_night` (wed),
`bar_night` (thu), `club_night` (fri), `house_party_night` (fri, sat), `recovery_day` (sun). Dated:
`welcome_week, home_game, away_game, rivalry_game, homecoming, spirit_splash, halloween, halloweekend,
festival, edc, friendsgiving, last_day_of_classes, finals, winter_break, new_years_eve, new_years_day,
pirate_fest_trip, valentines, st_patricks, spring_break, spring_game, cinco_de_mayo,
graduation_weekend, fall_term, spring_term`. The football dates are placeholders until the real
schedule is in.

In `calendar.json` and `reactions.json` a top-level key that starts with `_` (`_notes`) is a note for
writers and carries no data.

### Lines

Generic lines the engine needs outside any beat. All chat lines are written plain (lowercase, no full
stop). Every array needs at least three variants.

```json
{
  "gossip": {
    "share": ["ok do not repeat this but {rumor}"],
    "replies": { "keep_quiet": "not saying a word", "pass_it_on": "oh everyone is hearing about this", "tell_them": "they should hear it from a friend" },
    "afterKeepQuiet": ["..."], "afterPassItOn": ["..."], "afterTellThem": ["..."]
  },
  "rsvp": {
    "yes": ["..."], "maybe": ["..."], "no": ["..."],
    "yesBecause": { "partner": ["..."], "family": ["..."], "friend": ["..."], "special": ["..."] },
    "noBecause":  { "beef": ["..."], "exes": ["..."], "busy": ["..."], "otherGroup": ["..."] }
  },
  "owner": { "fine": ["..."], "wary": ["..."], "no": ["..."] },
  "freeText": { "question": ["..."], "positive": ["..."], "negative": ["..."], "hype": ["..."], "other": ["..."] },
  "feed": {
    "comments": { "hype": { "label": "🔥🔥🔥", "says": ["..."] }, "tease": { "label": "...", "says": ["..."] }, "support": { "label": "...", "says": ["..."] } },
    "npc": ["..."]
  },
  "system": { "joined": "{a} joined", "left": "{a} left" }
}
```

Slots: `{rumor}` (the rumour's text), `{a}` (the person the line turns on: the rival, the partner, the
friend who is going), `{player}`, `{host}`, `{venue}`, `{date}` (the party date as "Friday" or
"Halloween"). `rsvp.*` lines are sent by the invitee, `owner.*` by the house owner, `gossip.share` by
the teller, `gossip.after*` by the teller after the player's reply, `freeText.*` by a thread member
answering the player, `feed.npc` by anyone commenting on a post, `feed.comments.*.says` are what the
poster answers when the player leaves that quick comment. Nothing filters these tables by who sends
them, so every line fits every possible sender: `feed.npc` comes from people in the picture and
people who were at the night as well, and an RSVP can come from, or go to, the house owner.

Where `lines.json` uses them: `{rumor}` only in `gossip.share`; `{a}` only in
`rsvp.yesBecause.partner|family|friend`, `rsvp.noBecause.beef|exes` and `system`; `{date}` in
`rsvp.yes|maybe|no` and `rsvp.yesBecause.special`; `{venue}` in `rsvp.yes|no`; `{player}` in `owner.*`
and `freeText.question`. `{host}` is not used, because the person sending an RSVP can be the host.

`feed.comments` must have `hype`, `tease` and `support`. Any other key there is one more quick comment
(only those three move numbers): it is listed in `view().feed.quickComments`, can be posted, and the
validator checks it exactly like the three. A key that starts with `_` is a note. A quick comment's
`label` is posted as the player's comment as written, so it takes no slots.

### Packs

```json
{
  "id": "house_party",
  "title": "House party",
  "kind": "party",
  "venue": "knight_house",
  "offer": { "tags": ["house_party_night"], "weight": 3, "blurbs": ["People are already asking what tonight is."] },
  "hosted": true,
  "chatName": "tonight 🏠",
  "cast": { "base": "residents", "size": [10, 22], "crossGroup": 0.35, "pet": true },
  "start": 1260, "energyStart": 40,
  "phases": [
    { "id": "pregame", "label": "Pregame", "beats": [2, 3], "minutesPerBeat": 20, "narration": ["..."] },
    { "id": "peak",    "label": "Peak",    "beats": [4, 6], "minutesPerBeat": 25 },
    { "id": "late",    "label": "Late",    "beats": [2, 4], "minutesPerBeat": 30 }
  ],
  "intro": { ...beat without phase/weight... },
  "outro": { ...beat without phase/weight... },
  "beats": [ ... ]
}
```

`kind`: `party, bar, club, tailgate, holiday, festival, road_trip, spring_break, hangout` for nights
out; `overlay` for beats that mix into other packs; `ambient` for the time between nights out;
`ripple` for beats that answer ripple events.

- **Scenario packs** need `venue`, `offer`, `cast`, `phases`, `beats`. `offer.tags` may be empty for a
  scenario that is only ever put on the menu by an `offer` effect. `offer.when` (optional) takes the
  same keys as a beat's `when` (`playerIs`, `world`, `dayTags`, `chance`) and hides the offer when it fails.
  Pending one-off offers live in `state.offers: [{ scenarioId, untilDay }]` and are dropped when they
  expire or are taken.
- `hosted: true` means the scenario happens at the house and the party planner can launch it. A phase
  may carry `at: { "dayOffset": 1, "minutes": 660 }` to move the clock (multi-day trips), and `venue`
  to change place (a pregame at the house, then downtown).
- **Overlay packs** carry `"into": ["party", "bar", "club"]` (pack kinds) or `"into": "any"`, and
  `"share": 0.25`, the chance that a draw comes from overlays instead of the scenario's own beats (when multiple overlays apply, their shares scale proportionally if their sum exceeds 0.35).
- **Ambient packs** have only `beats`. They fire from `passTime`, with everyone as the pool.
- **Ripple packs** have only `beats`, each with `"ripple": "<tag>"`.

`cast.base` is `residents` (all present residents, then friends until `size`), `main_crew`, `everyone`
or `small` (the player plus 3-6 close friends: road trips). `crossGroup` is the chance each member of
another group comes along; they come more readily when the bridge is going.

### Beats

```json
{
  "id": "hp_aux_war",
  "phase": ["peak", "late"],
  "weight": 3,
  "tags": ["drama"],
  "max": 1,
  "cooldownDays": 6,
  "after": "hp_someone_brought_a_speaker",
  "when": { "world": { "partyEnergy": [40, 100] }, "minPresent": 8 },
  "roles": {
    "a": { "where": { "trait": { "reckless": [55, 100] } } },
    "b": { "rel": [{ "with": "a", "tension": [15, 100] }], "pick": { "by": "tension:a", "order": "max" } }
  },
  "recall": { "role": "a", "tags": ["embarrassing"] },
  "narration": ["{a} unplugs the aux halfway through a song. {b} was not done with that song."],
  "chat": [{ "thread": "event", "from": "b", "text": "who touched the aux" }],
  "feed": [{ "from": "a", "kind": "story", "caption": "taking requests (no)", "tags": ["aux"] }],
  "effects": [
    { "op": "pair", "a": "a", "b": "b", "tension": 8 },
    { "op": "world", "partyEnergy": -5, "drama": 3 }
  ]
}
```

Fields: `id` (unique across all packs, snake_case, prefixed by the pack), `phase` (ids; omit for any),
`weight` (default 1), `tags`, `max` (times per night, default 1), `cooldownDays` (default 0),
`after` (another beat id that must have fired tonight), `ripple` (answers that tag), `when`, `roles`,
`recall`, `narration` (array of variants, one is picked), `chat`, `feed`, `effects`, `choice`.
A beat needs at least one of `narration`, `chat`, `feed`.

Tags the engine reads: `drama` (weight × (0.6 + drama/60)), `romance`, `wholesome` (weight × 1.5 when
drama > 60), `chaos` (weight × (0.5 + partyEnergy/60)), `pet` (needs the pet present), `late`
(weight × 2 after 1:00 AM). The validator reads `jealousy`: a beat about someone getting too close
to somebody's partner needs a role with `rel: [{ "with": ..., "rival": true }]`, so the rival is
never family, the pet, or someone out of romance (ground rule 4). Other tags are free.

**`when`** (all optional, all must hold):

| Key | Meaning |
|---|---|
| `world` | `{ stat: [lo, hi] }` |
| `flags`, `notFlags` | scenario flags set by `flag` effects |
| `minPresent`, `maxPresent` | humans at the scenario, player included |
| `playerIs`, `playerNot` | `owner`, `host`, `bridge`, `resident`, `single`, `talking`, `dating`, `seeing` (`talking` or `dating`), `protected` |
| `clock` | `[fromMinutes, toMinutes]`, tonight's clock, may pass 1440 |
| `slot` | ambient only: `morning, afternoon, evening, night` |
| `dayTags` | any of these calendar tags today |
| `after` | ambient only: `{ "kinds": ["party"], "hosted": true }`, last night matched |
| `chance` | 0-1, an extra roll |

**Roles.** Each key is a slot name (`a`-`z`, or a word; not `player`, `venue`, `host`, `owner`, `bridge`,
`pet`, `memory`). All roles in a beat are different people. Roles are filled in the order written; if
a later role cannot be filled the engine reshuffles and retries (up to 12 times), then gives up on the
beat.

```json
{ "who": "present", "where": { ... }, "rel": [ ... ], "pick": "random" }
```

`who`:

| Value | Pool |
|---|---|
| `present` (default) | humans at the scenario, not the player |
| `player` | the player. Write "you" in narration for this role, never `{slot}` |
| `absent` | humans not at the scenario, not the player |
| `anyone` | any human, not the player (ambient default) |
| `resident` | present residents, not the player |
| `host` | whoever speaks for the house tonight: the owner, or the owner's partner when the player is the owner |
| `owner` | the house owner. The beat is skipped when the player is the owner |
| `bridge` | the group bridge (skipped when the player is the bridge) |
| `pet` | the pet, when present |
| `group:<id>` | present members of that group |
| `namesake` | present humans who share a first name with another cast member |

`where`: `tag: "<tag>"` (has it), `tagsAny: [..]`, `notTag: "<tag>"`, `trait: { name: [lo, hi] }`, `drunk: [lo, hi]`, `energy: [lo, hi]`, `mood: [..]`,
`resident: bool`, `group: id`, `single: bool` (not dating anyone), `protected: bool`, `not: "host" | "owner" | "bridge"`,
`present: bool` (at the scenario or not: `host`, `owner` and `bridge` do not have to be in the room unless a role says so),
`wasThere: bool` (was at last night at any point, people who left early or turned up late included: `lastNight.attended`),
`hasProp` and `noProp` (see Text, below).

`rel`: a list of conditions against earlier roles: `with` (slot name, or `player`, `host`, `owner`, `bridge`, `pet`), then any of `trust`, `tension`,
`attraction` (this role toward `with`), `attractionBack`, each `[lo, hi]`; `status: [..]`;
`sameGroup: bool`; `family: bool`; `bond: bool` (a seed friend link); `canRomance: true` (the guards in ground rule 4 allow these two);
`rival: true` (could be a romantic rival for `with`: the static half of ground rule 4 allows the two, so not family, not
the pet, neither removed by `noRomanceIds` or `noRomancePairs`, and neither in a protected couple with someone else; who
is dating whom right now does not matter); `namesakeOf: true` (shares a first name with `with`).
A pair with the pet keeps only `trust`, so with `with: "pet"` the only condition is `trust` (anything
else is a content error).

`pick`: `"random"`, or `{ "by": "trait.<name>" | "drunk" | "trust:<slot>" | "tension:<slot>" | "attraction:<slot>", "order": "max" | "min" }`,
which chooses among the top three at random. With the pet only `trust:pet` (whoever the pet trusts most). A random role (no `pick`, or `"random"`) that sends a
chat line anywhere in the beat (its `chat`, an option's `chat`, a reply's `then`) is drawn by weight
`10 + chatty`, so the talkative do most of the texting; any other random role is drawn evenly.

**Text.** In `narration`, `text`, `caption`, `prompt`, `label`:

- `{a}` the first name of role `a`; `{a's}` possessive; `{a.full}` the disambiguated label from the
  seed ("Rachel (Dustin's crew)").
- `{venue}`, `{spot}` (a random spot at the venue), `{host}`, `{owner}`, `{bridge}`, `{pet}`, `{pet.kind}`,
  `{memory}` (from `recall`), `{player}` (the player's first name: chat, feed and labels only, never narration).
- `{a.<key>}` renders a prop set tonight by a `prop` effect (`{a.costume}`). A beat whose text uses one is
  skipped unless that role has the prop; `where: { "hasProp": "costume" }` and `"noProp": "costume"` filter on it.
  The one exception: a beat's own `prop` effects are applied before its text is rendered, so a beat (or an
  option, or a reply) may hand out a prop and name it in the same breath ("{a} shows up as {a.costume}").
  The player's props are only ever set by a choice option or a chat reply.
- A beat whose text uses `{host}`, `{owner}` or `{bridge}` is skipped when that person is the player.
- Chat text is written plain: lowercase, no full stop. The sender's `textStyle` is applied on output.
  Narration is written as finished prose, present tense.
- `recall: { role?, tags?, minAgeDays?, maxAgeDays? }` binds a past memory to `{memory}`: one of
  `role`'s memories with any of `tags`, at least `minAgeDays` and at most `maxAgeDays` old (0 is
  today; the morning after a night, last night's memories are 1 day old). Memory texts are clauses
  that read after "that" ("Chance lost a shoe in the pool"). No memory, no beat.

**`chat`** entries: `{ "thread", "from": "<slot>", "text", "replies"? }`. `thread` is `house`
(residents), `crew` (the player's group), `event` (tonight's thread: everyone who came), or
`dm:<slot>` (between the player and that role). A player who does not live at the house has no
`house` thread, and a beat with a chat line to `house` anywhere in it (an option's or a reply's
`then` included) is never played for them: the house chat is for the people who live there. If the sender is not in the thread the engine reroutes:
`event` when a scenario is running and they are there, else a DM. `from` can never be a player role.
`replies` makes the message a question to the player:
`[{ "id", "label", "tone", "effects"?, "then"?: [chat entries] }]`, where `label` is what the player sends.

**`feed`** entries: `{ "from": "<slot>", "kind": "story" | "post", "caption", "tags"?, "with"?: [slots] }`.

**`choice`**: only in a beat with a `player` role.

```json
"choice": {
  "prompt": "{a} is looking at you for backup.",
  "options": [
    { "id": "back_a", "label": "Back {a} up", "tone": "loyal",
      "narration": "You say the song was mid. {b} stares at you.",
      "chat": [], "feed": [],
      "effects": [{ "op": "pair", "a": "p", "b": "a", "trust": 6 }, { "op": "pair", "a": "p", "b": "b", "tension": 5 }] },
    { "id": "stay_out", "label": "Stay out of it", "tone": "chill", "effects": [] }
  ]
}
```

Two to four options. `tone` is one of `loyal, honest, chill, chaotic, petty, flirty, responsible, deflect, hype, kind`.
An option may carry `when` (hidden if it fails). Option `narration` is the one place narration may say
what the player did.

**Effects.** `a`, `b`, `who` and lists like `about` take slot names, or one of `player`, `host`, `owner`,
`bridge`, `pet` (see "Engine notes"). Deltas are clamped per effect:
pair ±15, char ±30, world ±20. All stats clamp to 0-100.

| Op | Fields |
|---|---|
| `pair` | `a`, `b`, any of `trust`, `tension` (shared), `attraction` (a toward b), `attractionBack` (b toward a) |
| `status` | `a`, `b`, `set`: `talking, dating, exes, none` |
| `char` | `who`, any of `drunk`, `energy` (deltas), `mood` (set), `trait: { name: delta }` (±5 at most) |
| `world` | any of `houseHeat, partyEnergy, campusRep, mess, drama` |
| `memory` | `text`, `who: [slots]`, `tags`, `weight` 1-3 |
| `rumor` | `text`, `about: [slots]`, `valence` −1..1, `juicy` 1-3, `witnesses`?: [slots] (default: every role in the beat) |
| `flag` | `set` or `clear`: a flag name |
| `ripple` | `tag`: one of the ripple tags |
| `leave` / `arrive` | `who`: the role leaves the scenario, or (cast with `who: "absent"`) joins it |
| `moment` | `caption`, `about: [slots]`, `risk`: `hype, wholesome, embarrassing`. Something the player may post |
| `mini` | `game`: `beer_pong` or `dj_booth`, `with`?: [slots]. Offers the mini-game to the UI |
| `queue` | `beat`: id, `in`: beats from now (default 1). Schedules a follow-up |
| `offer` | `scenario`: a pack id, `days` (default 2). Puts that scenario on the `tonight()` menu for the next N days, marked special. This is how a spontaneous road trip, a date, or "same time tomorrow" gets offered |
| `prop` | `who`, `key`, and `value` or `oneOf: [..]` (picked once). A named detail that sticks to a person for the night: a costume, what they are drinking, which team they called. Rendered as `{a.<key>}`. Stored in `state.scenario.props[charId][key]` |
| `end` | ends the night after this beat |

Player guard: outside a choice option, a `status` effect that includes a player role, and an
`attraction` whose `a` is a player role (or `attractionBack` whose `b` is), are content errors.

## Gossip

A `rumor` effect records what was seen, who it is about, and who saw it. Rumours move in rounds
(two after each night, one per `passTime`). In a round, each person who knows a rumour and is not its
subject may tell each person they trust at 55 or more who has not heard it:

`p = 0.08 + 0.06 × juicy + (petty − 50) / 250 + (social − 50) / 400`, then × 0.3 across groups unless
teller or listener is the bridge, and set to 0.9 between family with `alliance: true`.

- When it crosses groups and its subject is a namesake, there is a 35% chance it attaches to the other
  person with that name: a new rumour with `distortedFrom` set. This is the "wrong Rachel" mechanic.
- When a subject hears a rumour with negative valence, tension rises (4 × juicy) between the subject
  and the person who told the teller, `drama` rises, and if they are in different groups a
  `Event.CrossGroupClash` ripple is raised. Three things keep this from feeding itself: hearsay does
  not stick to anyone tagged `easygoing` (when the subject or the one blamed is, nobody is blamed,
  no tension, no clash; `drama` still rises); a story that came out of a scene answering a ripple
  (its `origin.beatId` is a beat with `ripple`) raises no clash, because the fallout of an event is
  not a new event; and gossip raises a clash for the same two people at most once in a rumour's
  lifetime (10 days, kept in `state.clashes`).
- When the player hears one, a `rumor` output is emitted and the teller sends a DM built from
  `lines.gossip.share`, with replies `keep_quiet` (loyal), `pass_it_on` (petty: the player's closest
  friend now knows, and so on), `tell_them` (honest: the subject hears it from the player, trust up
  with the subject, tension up with the teller).

## Ripple events

Tags (also the gameplay tags in Unreal): `Event.KelseyHouseWarning`, `Event.CrowdSurge`,
`Event.CrossGroupClash`, `Event.SpontaneousRoadTrip`, `Event.GrizzlyChaos`.

Raised by a `ripple` effect, by `react`, or automatically after a beat:

| Tag | Automatic when |
|---|---|
| `Event.KelseyHouseWarning` | hosted at the house and `houseHeat` ≥ 65 (once a night). At ≥ 85 the flag `shutdown` is set and the night jumps to its last phase; with the flag `owner_wary` (a planned party the owner only allowed on one condition) that happens at the first warning, once the warning's answer has played |
| `Event.CrowdSurge` | `partyEnergy` ≥ 85 with 12 or more present (once a night) |
| `Event.CrossGroupClash` | a tension rise of 8 or more, or new beef, between present members of different groups (once a night) |
| `Event.GrizzlyChaos` | hosted, pet present, `mess` ≥ 60, 20% a beat (once a night) |
| `Event.SpontaneousRoadTrip` | only by effect or `react` |

A ripple emits a `ripple` output, then the engine queues the best eligible beat with that `ripple` tag
(the scenario's own first, then ripple packs) as the next beat. A ripple raised when the night has no
beat left still gets its answer (see "Engine notes", Beats).

## Engine API

```js
import { createDirector, validateContent, RIPPLE_TAGS, TONES, MOODS } from './director-core.mjs';

const director = createDirector({ cast, content });   // throws if validateContent finds errors
const state = director.newGame({ playerId, seed });   // playerId must be eligible per cast.playerSelection
```

Every call below mutates `state` and returns an array of outputs, unless noted (`view`, `tonight`
and `party.preview` only read; `react` returns its Reaction).

| Call | Does |
|---|---|
| `director.view(state)` | Returns the view model (below). No mutation. |
| `director.tonight(state)` | Returns offers for today: `[{ scenarioId, title, blurb, venue: { id, name }, kind, hosted, special, label, going: [ids] }]`. No mutation. `going` is a stable preview for the day. |
| `director.startScenario(state, scenarioId, opts?)` | Starts a night: picks who came, sets the clock to the pack's `start`, opens the event thread, plays `intro`. `opts.present` overrides who came. Throws if a scenario is already running. |
| `director.advance(state)` | Plays the next beat (queued first, then drawn). When a phase runs out it moves to the next and emits `phase`. After the last phase it calls `endScenario`. If a choice is pending it returns that choice again and does nothing else. |
| `director.choose(state, optionId)` | Resolves the pending choice. |
| `director.endScenario(state)` | Plays `outro`, runs two gossip rounds, sweeps statuses, writes `state.lastNight`, moves the clock to 10:00 the next morning, and plays up to three ambient beats whose `when.after` matches. |
| `director.passTime(state)` | Moves to the next slot of the day (wrapping to the next morning, which runs the daily drift), plays 1-3 ambient beats, runs one gossip round, lets pending RSVPs arrive. The count is paced by n, how many ambient beats could fire right now (rested, `when` holds): at most ⌈n / `AMBIENT_LOW_WATER`⌉ (6), so one while n is six or fewer and two while it is twelve or fewer, and a quiet stretch is not used up in a morning. A slot plays nothing only when no ambient beat can fire at all. |
| `director.nextDay(state)` | `passTime` until the next morning. |
| `director.jumpTo(state, 'YYYY-MM-DD')` | Dev: moves the clock to that morning, applying daily drift for the days skipped and nothing else. |
| `director.sendChat(state, { threadId, replyId?, messageId?, text? })` | A quick reply (applies its effects, plays its `then`), or free text (posted as is; in a DM the other person always answers once, in a group 0-2 members answer, from `lines.freeText` by a crude read of the text: question, positive, negative, hype, other). See "Chat and feed". |
| `director.markRead(state, threadId)` | Clears unread. `'feed'` marks every feed item seen instead. |
| `director.feedLike(state, itemId)` | Once per item: trust +1 with the poster. Emits `feed_update`. |
| `director.feedComment(state, itemId, { quickId?, text? })` | Quick comments come from `lines.feed.comments` (`hype, tease, support`, and any other key there); the poster answers. Emits `feed_update`. |
| `director.postMoment(state, momentId, { kind })` | The player posts a moment as a story (the default) or post. `hype`: `campusRep` up, and at a hosted night `houseHeat` up and a chance of extra arrivals. `wholesome`: trust up with the people in it. `embarrassing`: likes up, tension up with the people in it, a rumour is born. |
| `director.postSnap(state, { photo?, caption?, kind?, risk?, with? })` | Posts a custom caption and optional compact base64 image data URL (`photo`) directly to the phone feed as a story or post (`kind`). Applies social effects by `risk` and `with`, and emits `feed_update`. |
| `director.react(state, event)` | Returns one Reaction object (below), applied to state. Not an outputs array. |
| `director.miniGame(state, event)` | Folds a mini-game event into the night (below). Its outputs carry the reaction, if there was one. |
| `director.party.preview(state, plan)` | Returns a forecast. No mutation, no dice: the same plan in the same save always gets the same forecast. |
| `director.party.send(state, plan)` | Saves the plan, asks the owner (when the player is not the owner), sends invites; RSVPs start arriving. |
| `director.party.cancel(state)` | Cancels; people who said yes are mildly annoyed. |
| `director.party.start(state)` | On the plan's date: starts the planned scenario with the people who said yes, some maybes, plus-ones if they were welcome and crashers if it was posted publicly. Refused if the owner said no. |

Errors (unknown id, no pending choice, wrong time) throw `DirectorError` with a `code`. A call that
throws has changed nothing in the save. Every mutating call except
`jumpTo` ends the same way: a planned party whose date has gone by is dropped (with a `toast`), and
the feed collects the likes and comments its items have earned by now (see "Chat and feed").

### Outputs

```js
{ type: 'scenario', event: 'start' | 'end', scenarioId, title, venue: { id, name } }
{ type: 'phase', scenarioId, phase: { id, label, index, count } }
{ type: 'narration', text, beatId }
{ type: 'chat', threadId, message: { id, from, text, t: { day, minutes }, replies?: [{ id, label, tone }] } }
{ type: 'feed', item: { id, from, kind, caption, scene: { venueId, emoji, palette, tags }, with, t } }
{ type: 'feed_update', itemId, likes: n, liked: bool, comments: [{ from, text }] }   // after the player liked or commented
{ type: 'choice', choice: { beatId, prompt, options: [{ id, label, tone }] } }
{ type: 'moment', moment: { id, caption, about, risk } }
{ type: 'mini', game, with: [ids] }
{ type: 'status', a, b, from, to }
{ type: 'rumor', rumorId, text, about: [ids], heardFrom }
{ type: 'ripple', tag, reason }
{ type: 'rsvp', charId, answer: 'yes' | 'maybe' | 'no', reason }      // reason: null, or a key of lines.rsvp.yesBecause / noBecause
{ type: 'reaction', reaction }                                         // from miniGame: the Reaction of the react it caused
{ type: 'world', world: {...}, deltas: {...} }          // once per call that changed it
{ type: 'toast', text }
```

Text in outputs is fully rendered: no `{slot}` survives. `OUTPUT_TYPES` lists every `type`.
Outputs are the caller's to keep: no output shares an object with the save or with the content (and
the save shares none with the content), so a host may edit them in place before it sends them (see
"Writer seam") without changing the save or what later calls say.

### View model

`director.view(state)` returns everything a UI needs, already resolved to names:

```js
{
  player: { id, name },
  date: { iso, weekday, label, minutes, time, slot, dayIndex, tags: [..], special: null | label },
  world: { houseHeat, partyEnergy, campusRep, mess, drama },
  cast: [{ id, name, displayName, group, isResident, isPet, mood, drunk, present, isPlayer,
           rel: null | { trust, tension, status, likesYou } }],     // rel is toward the player; likesYou is their attraction, bucketed 'no' | 'maybe' | 'yes'
  scenario: null | { id, title, kind, hosted, venue: { id, name, emoji, palette },
                     phase: { id, label, index, count }, beat, beatsTotal, present: [ids],
                     choice: null | { beatId, prompt, options: [{ id, label, tone }] },
                     minis: [{ game, with: [ids] }], flags: [..] },
  tonight: [...],                                                  // as director.tonight
  threads: [{ id, name, kind: 'group' | 'event' | 'dm' | 'plan', members: [ids], unread,
              last: null | { from, text, t },
              messages: [{ id, from, text, t, system?: true, replies?: [{ id, label, tone }], answered?: replyId }] }],   // last 60 each, newest thread first
  feed: { stories: [{ id, from, caption, scene, with, t, seen }],  // last 24 hours
          posts: [{ id, from, caption, scene, with, t, likes: n, liked: bool, comments: [{ from, text }] }],
          moments: [{ id, caption, about, risk }],                  // not yet posted
          quickComments: [{ id, label }] },
  party: null | { id, plan, status, approval: null | { answer, text }, rsvps: [{ id, answer, reason }], forecast },
  couples: [{ a, b, status }],                                      // talking, dating, exes, beef that the player would know about
  rumors: [{ id, text, about, heardFrom, day }],                    // the ones the player has heard
  lastNight: null | {...},
  calendar: [{ iso, label, tags, scenarioIds }],                    // next 12 named days
  log: [{ day, minutes, kind, text }]                               // last 60
}
```

`displayName` is the first name, or the seed's `disambiguation` label when two people share one.

The view is a copy: nothing a UI does to it reaches the save, and reading never changes the save.
`cast[].present` is true for the people at the running night and false for everyone between nights.
`scenario.beat` is how many beats the night has played and `beatsTotal` how many it will play as
things stand: `beat`, plus what is left of this phase and the phases still ahead. So it drops when a
shutdown skips phases or an `end` effect ends the night (then it is `beat`), and grows with each
encore; `beat` never passes it.
Threads are ordered by their newest message; `feed.stories` and `feed.posts` are newest first.
`party.forecast` is live: answers that are in stand as given, the rest are still the forecast's guess.
`couples` lists a pair when the player is in it, when it is a seed couple still dating, when the
change happened in front of the player (they picked it, it happened in a beat of the night they
are at, or both people were at that night: the pair then carries `seen: true` in the save), or when
the player has heard a rumour about the two. `rumors[].heardFrom` is null for something the player
saw first-hand. `calendar` is each labelled date and each labelled range once (listed from today
when it has begun), soonest first; `scenarioIds` are the packs whose `offer.tags` share a tag with
the entry.

### Chat and feed

`sendChat` with a `replyId` is a quick reply to a message that asked something: the one named by
`messageId`, or else the newest unanswered message in the thread that offers that reply. The
reply's `label` goes up as the player's own message (as written: the player's lines are never put
in a text style), then its effects apply (its `prop` effects first, as in a beat) and its `then` lines
follow. So a `then` line from someone the reply brought in (`arrive`) lands in tonight's thread after
their "joined" line, and one from someone it sent home (`leave`) still reaches the thread they were in.
For a gossip DM the reply is
`keep_quiet`, `pass_it_on` or `tell_them` (see "Gossip").

Without a `replyId` the call is free text: trimmed, cut at 500 characters, posted as typed. Here and
for feed comments a character is a code point, so an emoji on the cut is kept whole or left out,
never cut in half.
`dm:<id>` opens the one-to-one thread with that person when it does not exist yet. In a DM the
other person always answers, once. In a group nobody answers 15% of the time, one person 45%, two
40%, picked by weight `10 + chatty`; in tonight's thread only the people still at the night
answer. The answer is a line from `lines.freeText` for the crude read of the text, in the sender's
text style; a variant whose slot would be the sender themselves is passed over. Free text moves no
numbers.

`feedLike` counts once per item; liking your own post moves nothing. `feedComment` posts the quick
comment's `label`, or free text (280 characters at most), as the player's comment. The poster
answers a quick comment with a line from its `says`, and the player's first comment on an item also
moves the pair: `hype` trust +1, `support` trust +2, `tease` trust +1 when the poster reads the
player warm and tension +2 when cold. The poster answers free text with chance
`0.35 + chatty / 200`, from `lines.freeText`, and nothing moves. Nobody answers the player on the
player's own post.

`postMoment` puts the moment up as the player's feed item, tagged with its `risk`, `with` the
people in it. `hype`: `campusRep` +2; during a hosted night at the house also `houseHeat` +3 and a
50% chance that one or two of the most social people not there turn up. `wholesome`: trust +3 with
each person in it. `embarrassing`: half again as many likes (`boost` on the item), tension +4 with
each person in it, and a rumour about the people in it (valence −0.5, juicy 2) that the player and
the first people to like the post know first-hand.

Everyone else likes and comments on their own. Whether and when a person likes or comments on an
item is settled by a hash of the save's seed, the item and the person, never by the rng: 40% of
what an item will ever get is there at once, 65% after an hour, 85% after four hours, all of it
after twelve, and nothing is added after two days. A like is more likely from someone who started
out trusting the poster, from the poster's own group, and from anyone in the picture; a comment
(a line from `lines.feed.npc`, three per item at most) comes from the talkative. They arrive
without an output, at the end of any call that can pass time, in the order they would have turned
up, so an item reads the same whichever calls passed the time. The player never likes or comments
on their own.

### Party planner

```js
plan = {
  scenarioId: 'house_party',            // any pack with hosted: true
  date: 'YYYY-MM-DD',                   // today or later
  invited: [ids],
  openness: 'invite_only' | 'plus_ones' | 'posted',
  extras: ['beer_pong', 'dj', 'pool', 'firepit', 'movie_room'],
  supplies: 'byob' | 'chip_in' | 'host_covers',
  neighborsWarned: true
}

forecast = {
  expected: n, yes: [ids], maybe: [ids], no: [ids],
  vibe: 0-100, dramaRisk: 0-100, heatRisk: 0-100,
  conflicts: [{ a, b, kind: 'beef' | 'exes' | 'namesakes' | 'cross_group', text }],
  ownerMood: 'fine' | 'wary' | 'no',
  notes: ['...']
}
```

The owner's answer depends on `houseHeat`, `mess`, and trust between owner and player; when the
player is the owner it is always fine. Each invitee answers from trust with the player and the host,
their `social` trait, whether the date is special, who else is invited (a partner, family or close
friend pulls them in; beef or an ex pushes them out), and, for another group, whether the bridge is
coming. Reasons come from `lines.rsvp`. `posted` adds crashers and heat; `neighborsWarned` takes the
edge off `houseHeat`; each extra changes the forecast and the night (`dj` and `beer_pong` add `mini`
offers, `pool` and `firepit` add mess and vibe).

**The plan.** Only `scenarioId` and `date` are required: `invited` defaults to nobody, `openness` to
`invite_only`, `extras` to none, `supplies` to `byob`, `neighborsWarned` to false. The player and
the pet are dropped from `invited`, and the engine keeps the list in cast order. A plan that cannot
be used throws `bad_plan` (a shape or a value outside the lists above, or a scenario that is not
`hosted`), `unknown_scenario`, `bad_date` (not a date, or before today) or `unknown_character`.

**The forecast** has no dice in it. `expected` counts guests, not the player: every yes, half the
maybes, and walk-ins when the door is open (a quarter of the yeses with `plus_ones`, three more
when `posted`). `conflicts` are pairs among the player and the invited, ten at most: `beef` first,
then `exes`, `cross_group` (different groups, tension 25 or more), `namesakes`. `vibe`, `dramaRisk`
and `heatRisk` are readings for the UI and decide nothing on the night. `notes` are finished
sentences. Once a plan is sent, `view().party.forecast` is the same forecast with the answers that
are in standing as given.

**The owner** is not asked when the player owns the house. Otherwise
`strain = houseHeat × 0.6 + mess × 0.4 − (trust between owner and player − 50) × 0.5`, plus 8 when
`posted`, plus 5 for more than 18 invited, minus 6 when `neighborsWarned`: `no` at 60 or more,
`wary` at 32 or more, else `fine`.

**An invitee** says yes at a score of 0.6 or more, maybe at 0.42 or more, else no:

```
0.45
+ (trust with the player − 50) / 100 × 0.6
+ (trust with the host − 50) / 100 × 0.3        when they are not the host themselves
+ (social − 50) / 100 × 0.5
+ 0.25   they live at the house
+ 0.25   the date is a named day: a dated calendar entry with a label (a labelled week is not)
+ 0.30   their partner is invited, or is the player
+ 0.20   family is invited, or is the player
+ 0.12   a close friend is invited: a seed friend link, or trust 75 or more
− 0.45   someone they have beef with is invited
− 0.30   an ex is invited
− 0.04   they are from another group and the bridge is coming; − 0.34 when the bridge is not
+ 0.06   host_covers; − 0.04 chip_in
± 0.25   a wobble from hash32(seed, 'rsvp', scenarioId, date, id)
```

"The bridge is coming" means the bridge is invited and their own answer is not no (it always holds
when the player is the bridge). A yes gives one of the reasons that apply (`partner`, `family`,
`friend`, `special`) or none, picked by hash so a guest list does not answer in chorus; a maybe
gives none; a no gives `beef`, else `exes`, else `otherGroup` (another group, the bridge not
coming), else `busy`. In the save an RSVP also carries `about`: the person the reason turns on.

**`party.send`** throws `party_exists` while a plan is pending (one the owner refused is replaced).
The owner answers first, by DM, with a line from `lines.owner[answer]`; the save keeps
`approval: { answer, text, conditions }`, with `conditions: ['one_warning']` when wary. On a no the
plan stays with `status: 'refused'`, a `toast` says so, and no invites go out. Otherwise the invites
are a thread `plan:<partyId>` of kind `plan` (the player and everyone invited; the save keeps the
last three), opened by a system line "House party at the house, Friday"; when `posted`, the same
headline also goes on the feed as the player's post. When each invitee answers is fixed by hash:
45% as the invite lands, 75% by the end of the next slot of the day, 92% by the one after, everyone
by the third. Each answer is an `rsvp` output and a chat line in the plan thread from `lines.rsvp`
(`yes`, `maybe`, `no`, or `yesBecause.<reason>` / `noBecause.<reason>` with `{a}` the person it
turns on). An answer is worked out when it arrives, so what happened in between counts. A `toast`
marks the last one. `{date}` is the day's own name when it has one ("Halloween"), else the weekday.

**`party.start`** throws `no_party`, `party_refused`, `scenario_running`, or `bad_date` on any day
but the plan's. Whoever has not answered does so now. The night starts with the player, everyone
who said yes, each maybe at 50%, and the pet when the pack's `cast.pet` is set; unless
`invite_only`, each guest brings a plus-one 30% of the time (their partner, else their closest
friend at trust 60 or more, never someone who said no); when `posted`, two to five of the most
social people nobody invited turn up as well. The plan is cleared from the save and the scenario
runs with `playerHost: true`. The plan then sets flags content can read: `extra_<name>` for each
extra, `neighbors_warned`, the openness (`invite_only`, `plus_ones` or `posted`), and `owner_wary`.
Content keeps the plan's promises with them: strangers and late walk-ins stay away from an
`invite_only` night, and nobody asks who posted the address of a `posted` one. `posted` is
`houseHeat` +6 and a wary owner +5 from the start, and a wary owner's condition (`one_warning`) is
kept: the first `Event.KelseyHouseWarning` of the night shuts it down (see "Ripple events"); `beer_pong` and `dj` add `mini` offers (`beer_pong`, `dj_booth`); `pool` is `mess`
+4 and `partyEnergy` +4, `firepit` `mess` +2 and `partyEnergy` +3, `movie_room` `drama` −2,
`host_covers` `partyEnergy` +5, `byob` `mess` +2. While `neighbors_warned` is set, every rise in
`houseHeat` that night is halved (rounded up).

**`party.cancel`** throws `no_party`. Everyone who had said yes loses 2 trust with the player and
goes from a good mood to `annoyed`; the plan thread gets a system line and a `toast` confirms it.
A plan whose date goes by without `party.start` is dropped at the end of the call that passed the
date, with a `toast`; a refused plan lapses silently.

### `react(event)`

For things the player does in the world: the game or a mini-game reports an event, one character
answers, one bystander reacts, and the world moves.

```js
event = { type: 'spilled_drink', actorId?: playerId, targetId?, intensity?: 1 | 2 | 3 }

reaction = {
  speakerId, dialogue, internalThought, newMood,
  trustDelta, loyaltyDelta, dramaDelta, houseHeatDelta, partyEnergyDelta, campusRepDelta,
  bystanderId, bystanderReaction,
  rippleEvent            // a ripple tag or null
}
```

All six deltas are integers, bounded: trust and loyalty ±10, drama ±10, houseHeat ±15, partyEnergy
±15, campusRep ±5. `bystanderId` and `bystanderReaction` are null when nobody else is around. Rules
live in `reactions.json`:

```json
"events": {
  "spilled_drink": {
    "target": "explicit",
    "deltas": { "trust": -2, "drama": 1, "partyEnergy": -1, "mess": 3 },
    "byDisposition": {
      "warm":    { "dialogue": ["..."], "thought": ["..."], "mood": "amused", "trust": 1 },
      "neutral": { "dialogue": ["..."], "thought": ["..."], "mood": "annoyed" },
      "cold":    { "dialogue": ["..."], "thought": ["..."], "mood": "salty", "trust": -3, "drama": 2 }
    },
    "bystander": { "warm": ["..."], "neutral": ["..."], "cold": ["..."] },
    "ripple": { "tag": "Event.KelseyHouseWarning", "when": { "world": { "houseHeat": [65, 100] } } },
    "memory": "{actor} spilled a drink on {target}"
  }
}
```

A rule may also carry `drunk`, `needs` and `otherwise`:

```json
"flirted": {
  "target": "explicit",
  "needs": { "romance": true },
  "otherwise": { "dialogue": ["..."], "thought": ["..."], "mood": "amused", "drama": 1, "bystander": ["..."] },
  "deltas": { "trust": 1, "drama": 1 }, "byDisposition": { ... }, "bystander": { ... }, "memory": "..."
},
"drove_home": { "target": "nearest", "needs": { "actor": { "drunk": [0, 7] } }, "otherwise": { ... }, ... },
"made_shots": { "target": "nearest", "drunk": 8, ... }
```

- `drunk` (1-30) is what doing it adds to the actor's own `drunk` (a shot from the round they
  poured, a hit in the circle). It is applied, like the memory, only when the event is answered as
  written. This is how `drove_home` knows who is not driving.
- `needs` is what must hold for the rule to be answered as written. `romance: true` makes it a
  romantic event: only the person `targetId` names answers it (a human who is not the player and
  not the actor; nobody stands in, and the pet is not a person), and with nobody like that nothing
  happens at all: no speaker, no bystander, every delta 0, no memory, no ripple. `actor` is a
  `where` the actor must match (`drove_home`: `drunk: [0, 7]`, sober).
- `otherwise` is the answer when a need fails: the speaker's `canRomance` with the actor is false
  (ground rule 4), or the actor does not match `needs.actor`. Its `dialogue`, `thought` and `mood`
  replace the disposition's, its `bystander` lines (one list, not one per disposition) replace the
  rule's, and only its own numbers move (the rule's base `deltas` are for the event as written). A
  refused event keeps no memory, adds no `drunk` and raises no ripple. Its `mood` is never `flirty`.

`target` is `explicit` (the event names it), `host`, `owner`, `pet` or `nearest` (the present person
with the strongest feelings about the actor). Disposition is the target's read of the actor:
`trust − tension − 50`, `warm` at +15 or more, `cold` at −15 or less. The bystander is someone present
who is not actor or target; their line is picked by their own disposition toward the actor. Deltas
scale with `intensity`. Slots in reaction text: `{actor}`, `{target}`, `{bystander}`, `{venue}`, `{pet}`.

Who answers: never the player, and never whoever did the thing. `explicit` is `targetId` when it
names a person, wherever they are; `nearest` takes a `targetId` the same way; `owner` passes to the
host when the owner is the player; and any of these passes to `nearest` when its own target cannot
answer, except in a romantic rule (`needs.romance`), which only the named person answers. `pet` is
the pet and nobody stands in for it: when the pet cannot answer, `speakerId`,
`dialogue`, `internalThought` and `newMood` are null and trust and loyalty are 0, as they are
whenever nobody is around. The pet answers no other kind of rule and is never the bystander. The
people "present" are everyone at the running night, or between nights the people who live at the
house. "Strongest feelings" is `max(trust − 50, 0) + tension`: a close friend or someone with a
problem, not someone who barely knows the actor. The bystander is picked by weight `10 + chatty`.

The numbers: each delta is `(deltas[stat] + byDisposition[read][stat]) × intensity`, rounded and
held to its bound; `intensity` is rounded into 1-3 and defaults to 1. The Reaction reports those
numbers, and they are applied through the usual rules: trust between actor and speaker,
`loyaltyDelta` to the speaker's `loyalty` trait, the speaker's mood, and the world (so `houseHeat`
only rises during a night at the house and `partyEnergy` only moves during a night, whatever the
Reaction says the event was worth). `mess` is applied (±20) but has no key in the Reaction. The
rule's `memory` is kept with actor and target (weight = intensity, tags `react` and the type), with
the player as "you"; it is skipped when one of its slots has nobody behind it. The ripple's `when`
is read after the deltas are in, and a tag is raised once a night. `director.react` returns only
the Reaction (a ripple it raises between nights is still answered in the same call: the scene is in
the save and its log, not in the return value). A host that wants the outputs as well calls the
run-level `react(run, event)` between `beginRun` and `finishRun`: the outputs are the `ripple`, the
answering scene's own outputs when the ripple was raised between nights, and `world`, and the save
ends up exactly as `director.react` leaves it. `react(run, event, { memory: false })`
leaves the rule's `memory` out, for a caller that writes its own (beer pong does). An unknown `type`
throws `unknown_event`, an unknown `actorId` or `targetId` `unknown_character`.
Reactions to the player say "you" in dialogue naturally, since they are spoken to the player.
When the target is the pet, `dialogue` is what the dog does, in asterisks. The numbers on a
disposition are written small and signed so that warm ≥ neutral ≥ cold holds whether they are added
to the base `deltas` or used in place of them.

Event types in `reactions.json`: `spilled_drink, broke_item, cleaned_up, aux_hijack, noise_complaint,
covered_for, snitched, flirted, compliment, insult, apology, defended, ditched, bought_round,
drove_home, late_rent, ate_leftovers, left_door_open, pet_fed, invited_crashers, posted_embarrassing,
shared_secret, beer_pong_win, beer_pong_loss, dj_drop_hit, dj_trainwreck, dj_request_played,
dj_request_ignored, started_chant, jumped_in_pool, suggested_road_trip, made_shots,
joined_smoke_circle, climbed_on_roof`.

`reactions.json` also carries `freeTextKeywords: { "positive": [..], "negative": [..], "hype": [..] }`:
the lowercase words and phrases behind the crude read of the player's free text in `sendChat`. A
single word matches as a whole word, a longer entry as a phrase; a question mark makes the text a
question first, and no match is `other`.

### Mini-game events

The web mini-games emit their own events; the web shell normalises them to these before calling
`director.miniGame`:

```js
{ game: 'beer_pong', type: 'result', won: true, cupsLeft: 3, partnerId?, opponentIds: [ids],
  highlights: { bounces, ballsBack, redemption: bool, streak } }
{ game: 'dj_booth', type: 'tick', energy: 0-100, noiseDb }
{ game: 'dj_booth', type: 'moment', kind: 'drop_hit' | 'trainwreck' | 'request_played' | 'request_ignored' | 'floor_cleared' | 'peak', requesterId? }
{ game: 'dj_booth', type: 'set_end', avgEnergy, peakEnergy, trainwrecks }
```

Beer pong: `campusRep`, trust with the partner, respect or salt from the opponents, a memory, and a
`react` of type `beer_pong_win` or `beer_pong_loss`. DJ `tick`: `partyEnergy` moves a third of the
way toward `energy`; at a hosted night after midnight `houseHeat` rises with `noiseDb` over 85.
DJ `moment` maps to `react` types `dj_drop_hit, dj_trainwreck, dj_request_played, dj_request_ignored`.

Where a mini-game event causes a `react`, the Reaction is in the outputs as
`{ type: 'reaction', reaction }`, before the `world` output. Content with no rule for that type
simply has no reaction. An event the engine does not know (the game, the type, or a DJ `kind`)
throws `unknown_event`; a partner, opponent or requester who is not in the cast `unknown_character`.

- **Beer pong.** A win is `campusRep` +1 and trust +3 with the partner (+1 after a loss). After a
  loss each opponent is trust +1. After a win an opponent with `petty` under 55 is trust +2; a
  pettier one is tension +2 and `salty`, and one more tension for each of: a redemption, four or
  more cups left, a streak of three or more. One memory tells it ("you and Dex beat Juno and Theo
  at beer pong with 4 cups to spare", tags `beer_pong` and `win` or `loss`), so the rule's own
  `memory` is left out. The `react` is aimed at the first opponent, else the partner, at intensity
  2 after a redemption, a blowout or a streak.
- **DJ `tick`** needs a running night. Over 85 dB after midnight at a hosted night, `houseHeat`
  rises by `min(5, ceil((noiseDb − 85) / 5))` a tick.
- **DJ `moment`.** The four that react are aimed at `requesterId` when there is one. `peak` is
  `partyEnergy` +6 and `campusRep` +1, `floor_cleared` `partyEnergy` −8 and `campusRep` −1, with no
  reaction.
- **DJ `set_end`.** `campusRep` +2 at `avgEnergy` 70 or more, +1 at 50 or more, −1 under 30, and
  one less for three or more trainwrecks; a memory of the set (tags `dj_booth`, and `win`, or
  `loss` and `embarrassing`).
- A beer pong `result` and a DJ `set_end` use up that game's `mini` offer for the night.

## Engine notes

What the runtime does where the sections above are brief. Content and tools can rely on these.

**Save.** `scenario` also carries `phaseBeats` (the beat count rolled for each phase when the night
starts), `ripples` (raised, waiting for the next beat), `encores` (beats added after the last one so
that a waiting ripple is answered), `threadId`, `once` (automatic ripples already raised), `ending`,
`playerHost`, `worldAtStart`, `recap`, `props` and `attended` (everyone who has been at the night at
any point: `present` at the start, plus everyone who arrived; nobody is taken off it when they
leave). `lastNight` also carries `kind`, `hosted`, `day` (the morning it ended on), `present` (who
was still there at the end), `attended`, `deltas` and `energyPeak`; the view's `lastNight` is the
same object. A stored chat message
with replies keeps each reply's `effects` and `then`, and a `ctx` (the roles of the beat that asked),
so the reply can be resolved in a later call; `answered` is the reply id once picked. A gossip DM
carries `gossip: { rumorId, tellerId }`. System lines ("X joined") are messages with `system: true`,
in the save and in the `chat` output. The phone and the planner add only what "State" lists: a
pair's `seen`, a feed item's `comments` and `boost`, and `party`. The save is bounded (`LIMITS`):
the last 300 log lines, 400 memories, 60 rumours, 200 messages a thread, 200 feed items, 40 moments,
the 6 newest event threads (`eventThreads`) and the 3 newest plan threads (`planThreads`).

**API.** `createDirector({ cast, content, rewrite?, onIssue? })`. `onIssue(issue)` is told when content
could not be played as written (`unresolved_slot`, `unresolved_ref`, `bad_sender`); the line still
goes out, with the slot removed. `director.engine` is `{ cast, content, index, rewrite, onIssue, hooks,
dayCache, warnings }`; `engine.hooks.slot(run)` runs at the end of every `passTime` slot, and
`createDirector` sets it to the planner's `partySlot`, which is where RSVPs arrive.
`startScenario(state, id, { present?, playerHost? })`: `present` is a
list of ids (the player is always added; anything but a list throws `bad_present`); `playerHost: true`
marks a night the player is throwing, which `playerIs: "host"` reads. Ids are looked up as the
content's own keys, so a name every object has (`constructor`) is unknown like any other. Error codes:
`invalid_content` (`error.details` holds the validator's errors), `bad_state`, `bad_player`,
`unknown_scenario`, `unknown_character`, `bad_present`, `scenario_running`,
`no_scenario`, `no_choice`, `unknown_option`, `unknown_reply`, `already_answered`, `unknown_rumor`,
`bad_date`; from the phone, `unknown_thread`, `unknown_message`, `empty_message`, `unknown_item`,
`unknown_comment`, `unknown_moment`, `already_posted`, `bad_kind`; from `react` and the mini-games,
`unknown_event`; from the planner, `bad_plan`, `party_exists`, `no_party`, `party_refused`.
`director-core.mjs` also exports every vocabulary (`TRAITS`, `TAGS`, `EFFECT_OPS`, `WHEN_KEYS`,
`OUTPUT_TYPES`, `PARTY_OPENNESS`, `PARTY_EXTRAS`, `PARTY_SUPPLIES`, `RSVP_ANSWERS`, `RSVP_REASONS`,
`OWNER_MOODS`, `CONFLICT_KINDS`, ...) and the helpers the phone, planner, `react` and mini-game code
build on (`postMessage`, `postFeed`, `applyReply`, `applyGossipReply`, `changePair`, `renderText`,
`raiseRipple`, `answerPendingRipples`, ...). Each helper takes a `run` from `beginRun(director.engine, state)`;
`finishRun(run)` first answers any ripple raised outside a night and still waiting (as every
`director.*` call does), then returns the outputs, with the `world` output last. Every `director.*` call is also
exported in that form, for a host that wants to do several things in one run: `view`, `sendChat`,
`markRead`, `feedLike`, `feedComment`, `postMoment`, `postSnap`, `react`, `miniGame`, `previewParty`,
`sendParty`, `cancelParty`, `startParty`, with `readFreeText`, `reactionRule`, `partyForecast`,
`growFeed`, `dropStaleParty`, `baselineTrait` and the line-table helpers (`sayLine`,
`sayLineByHash`, `speakLine`, `lineFits`) beside them.

**Names without a role.** `player`, `host`, `owner`, `bridge` and `pet` work wherever a slot name
does: `a`, `b`, `who`, `about`, `witnesses`, `with` in effects; `rel.with`; `pick.by`
(`trust:player`; with the pet, `trust` only); chat `from` and `dm:<name>`; feed `from` and `with`. The skip rule for `{host}`,
`{owner}` and `{bridge}` covers these uses too: the beat is skipped when that person is the player
or does not exist. The host is never the player: when the player owns the house and has no partner
there is no host, and beats that need one are skipped.

**Beats.**

- `romance` beats weigh × 1.5 after midnight.
- Outside a night a beat fires at most once a day, whatever its `cooldownDays`. `max` counts within
  a night. The answer to a ripple is the exception to the first: outside a night it rests only its
  own `cooldownDays`, so an event raised again the same day, or at that night's party, still has it.
- `playerIs` with a list needs all of them; `playerNot` with a list needs none.
- `intro` and `outro` get the ids `<pack>_intro` and `<pack>_outro` when they have none. A phase's
  `narration` is emitted with `beatId: "phase:<id>"`.
- A `choice` cannot sit in an ambient beat or in an `outro`: ask with chat `replies` there.
- A queued beat keeps the people of the beat that queued it, for every role with the same name. It
  ignores `phase`, `weight` and `max`; its `when` must still hold or it is dropped. A kept person
  keeps the role only while they are still in its `who` pool and still fit its `where` and `rel`;
  one who no longer does is replaced by a fresh cast of that role, and with nobody to replace them
  the beat is dropped. The same goes for the two people a ripple remembers. Someone kept for a role
  is held back for it: a role cast fresh before it in the beat never draws them (while they still
  fit their own role), so a queued beat may list its new roles before its kept ones. `canKeep(run,
  beat, bound, needs?)` answers whether a beat could keep a set of people, without rolling anything.
- A ripple is answered by the next beat. When one is waiting and the night has no beat left (it was
  raised by the last beat, or the beat ended the night with `end`), the night runs one beat longer
  for the answer: at most three such beats a night, each added to the last phase's count (and to the
  view's `beatsTotal`). A ripple still waiting when the night is over (raised by the
  `outro`, or past the three) is answered in the same call the way a ripple outside a night is.
- Props that more than one pack reads: `ride` (set on whoever is staying sober to drive tonight;
  `ripples_core` asks for it before anyone gets in a car) and `costume`. Flags that more than one
  pack reads: `left_on_trip` (set by a road-trip answer in `ripples_core` when the player goes and
  the night ends; an `outro` that describes the venue asks `notFlags: ["left_on_trip"]`, since the
  player is not there to see it: `intro` and `outro` honour `when` like any beat).
- `ride` and ground rule 5. Sober is `drunk` at `SOBER_MAX` (7, exported) or under: less than one
  drink. A `prop` effect that would give `ride` to someone over that is refused. Whoever holds
  `ride` does not drink with the room (their `drunk` does not rise per beat), and anything that
  takes them over `SOBER_MAX` (a `char` effect, a reaction's `drunk`) takes `ride` away: they are
  not driving any more. So a beat that asks for `hasProp: "ride"` always gets a sober driver.
- A ripple raised by a clash or by gossip remembers the two people. The answering beat's roles `a`
  and `b` are those two when they fit its filters, the other way round when only that fits, and
  cast fresh when neither does.
- Outside a night a ripple is answered in the same call by the best beat in the ripple packs (one
  answer per tag per call: a tag raised again after it was answered in this call gets its `ripple`
  output and no second scene, so the call always ends). The validator makes an answer in a ripple
  pack that raises its own tag, or a tag whose answers lead back to it, an error.
- A ripple that no eligible beat can answer passes with its `ripple` output and no scene. So that
  this does not happen, a ripple pack gives each tag one answer that can always be cast: no `when`,
  no `cooldownDays`, no `choice`, roles that ask for nobody in particular, and `max` above 1 (an
  effect can raise a tag again on a night that already raised it, and `max` is 1 by default).
- `advance` skips a beat slot that nothing can fill, so a call always returns something to show.
- Props: `oneOf` never replaces a prop that is already set, `value` does. Keys are snake_case and
  not `full` or `kind`. Props end with the night, so an ambient beat cannot name one.

**Offers.** An `offer` effect on day D with `days: N` keeps the scenario on the menu up to and
including day D + N; a scenario already pending is extended, never shortened. In `offer.when`, the
keys `flags`, `notFlags`, `minPresent`, `maxPresent` and `clock` are errors (there is no night yet).
Its `chance` is settled once a day from a hash, so the menu is stable and `tonight()` never moves the
rng; a pending one-off offer skips `chance`. A one-off offer has `special: true`; `label` is the
calendar's label when the day has one for that pack, else null.

**People and relationships.**

- A `status` effect only applies from some states: `talking` from none, crush or exes; `dating` from
  none, crush, talking or exes; `exes` from dating or talking; `none` from talking, crush or exes.
  Anything else is refused quietly.
- Drift never takes tension or attraction below the pair's baseline, and never touches the player's
  own attraction.
- A crush with the player in it is automatic like any other. When the player's own attraction is
  under 60 the memory reads "<name> has a thing for you"; otherwise "there is a spark between you
  and <name>".
- Drama: a rumour adds its `juicy`, and again when a subject hears an ugly one about themselves; a
  tension rise of 5 or more adds one per 5; new beef adds 5; a break-up adds 3.
- The player's `drunk` never rises on its own (a `char` effect moves it), and neither does the
  `ride` holder's (see Beats, above). At `drunk` 85 (`WASTED_AT`) a person's mood becomes `wasted`,
  the player's included: whenever `drunk` changes and lands at 85 or more (the per-beat rise, a `char`
  effect, a reaction's `drunk`), at any kind of night or between nights. The drink wins over a `mood`
  written in the same `char` effect; a mood set later still lands. The morning reset leaves `tired`
  after `wasted` or `drunk` 60 and up, else `chill`.
- Attendance: `main_crew` is the owner's group. Default `size` is 8-16 for `residents` and
  `main_crew`, 12-30 for `everyone`, 4-7 for `small`. The `crossGroup` chance is × 1.4 when the
  bridge is going and × 0.6 when not.

**Gossip.** A rumour stops travelling 10 days after it starts; the save keeps the last 60, distorted
copies included, and one that is pushed out stops travelling at once. A gossip DM still waiting for
an answer about a rumour that was pushed out stops being a question (its `replies` are removed);
`sendChat` on a question whose rumour is missing throws `unknown_rumor`. The
player never passes one on unless they pick `pass_it_on` or `tell_them`. When the teller saw it
first-hand there is nobody "who told the teller": the subject blames nobody and only `drama` rises.
A rumour about the player arrives with no replies. A namesake swap rewrites the seed's
`disambiguation` label in the text where it appears.

**Validator.** Errors are things the engine cannot run or a ground rule forbids, including unknown
keys inside `when`, `where`, `rel`, `pick`, effects, chat, feed and choice (the choice object itself
and each option). Warnings: unknown keys
on packs, beats, phases and offers; a line table with fewer than three variants; tags, calendar
tags and props that nothing provides; a role nobody in the cast can fill; deltas beyond their clamp;
"you" in a beat with no player role; `slot` or `after` in a night's beat; night-only effects in an
ambient beat; an empty `offer.tags` on a pack that is neither `hosted` nor named by an `offer`
effect; an option or reply `label` that names a prop its own effects set (a label is shown before it
is picked, so the beat only plays once that prop is already set). A key that starts with `_` is a
note anywhere, not only at the top of `calendar.json` and `reactions.json`: inside a beat it is
never read as a slot or a prop, and under `reactions.events` it is not an event type. Player slots (`{player}`, or a `who: "player"` role) are errors in narration,
prompts, option narration and memory text, and allowed in chat, captions, labels, rumour and moment
text. Venue `spots` must not be empty, and `lines` and `reactions` are required.

Ground-rule errors the validator adds on top: a cast member written in by name (ground rule 1) in any
text that can take a slot (narration, chat, captions, prompts, labels, memory and rumour text, the
line tables, reaction text): a first name, a `disambiguation` label, the pet's name or an id, in any
letter case, as a whole word. A name that is also an ordinary word (`ORDINARY_WORD_NAMES`, exported:
"chance", "will") only counts capitalised in the middle of a sentence. Venue names, pack titles and
calendar labels take no slots and are not checked. Also: a `prop` effect that gives `ride` to a role whose
`where.drunk` is not inside `[0, SOBER_MAX]`; a beat tagged `jealousy` with no `rival` role; a
reaction rule that leaves anyone `flirty` without `needs: { "romance": true }`, a romantic rule
whose `target` is not `explicit`, `needs` without an `otherwise` (or `otherwise` without `needs`),
and an `otherwise` whose mood is `flirty`; a ripple answer in a ripple pack that raises its own tag,
or a tag whose answers lead back to its own. And one warning, once anything in the content hands
out `ride`: a role that goes to whoever is drunkest (`pick: { by: "drunk", order: "max" }`) or that
the beat hands a drink (a `char` effect with `drunk` above 0) without `where: { "noProp": "ride" }`
or a `drunk` floor above `SOBER_MAX`, since it could land on tonight's sober driver.

`--simulate` also watches ground rule 5 while it plays: after every call, anyone holding `ride`
with `drunk` over `SOBER_MAX` is reported as bad text ("a sober driver who has been drinking"),
which fails the run.

## Writer seam

`createDirector({ cast, content, rewrite })`: an optional synchronous `rewrite(kind, text, context)`
called on every rendered line (`kind` is `narration, chat, feed, dialogue, thought`). The default is
the identity. A model-backed writer belongs in the server, which can post-process outputs before it
sends them; the core stays synchronous and offline.
