# Writing scenario packs

The schema, the engine and every rule are in `server/DIRECTOR.md`. That file is the contract. This
one is the short version for someone about to write a pack: how to work, what goes wrong, how it
should sound, and what must never be in it.

## Workflow

1. Copy `packs/house_party.json`. It uses every engine feature once, and its `_note` keys say why
   each thing is there. (`_` keys are notes; the engine ignores them. No braces in a note.)
   `romance_core.json` is the model for an overlay, `ambient_core.json` for the time between
   nights, `ripples_core.json` for answers to ripple events.
2. Validate until there are no errors and no warnings:
   `node tools/director/validate-content.mjs --pack <id>`
3. Simulate, and read the whole report:
   `node tools/director/validate-content.mjs --simulate 40 --pack <id> --samples 60`
   - **never fired** lists each beat that did not play, with the reason: the phase, the `when` key
     that was never true, the role nobody could fill, or "could be cast, never drawn" (raise the
     weight, or accept it if the beat is meant to be rare).
   - **beats per night** against **slots planned** tells you whether the night runs dry.
   - **samples** are random rendered lines. Read all sixty out loud. Fix what a friend would not say.
4. Run it again with `--strip-tags`. Every tag is removed from the cast in memory. The night must
   still be full: a beat that leans on a tag is a bonus, never the plan.
5. `node --test "server/test/*.test.mjs"` (`content.test.mjs` plays the real packs).

## Ten mistakes, all of them made while writing the first four packs

1. **"you" inside a quote.** `'You two. Same brain.'` in narration counts as addressing the player,
   and the validator warns when the beat has no player role. Reword the quote.
2. **`{memory}` in a chat line.** A memory reads after the word "that" and calls the player "you"
   ("you and Sara are talking"). It only works in narration.
3. **Narrating a status change the engine refused.** `talking` only starts from none, crush or exes,
   `dating` from those or talking, `exes` from dating or talking. Put the same condition in the
   role's `rel`, so the text never announces something that did not happen.
4. **Slow arcs never arrive.** Attraction fades a point a day until two people are talking, tension
   three points a day. Two nights a week apart cannot build on each other, so an arc needs two
   pushes in one night (`queue` the second). A fight ends the night it starts unless it got two real
   pushes: from tension 20 the ambient beat `amb_still_salty` keeps it going between nights, and a
   week or two of that is beef (tension 70). `amb_squash_it` and `hp_beef_same_room` are the
   ways back out. Change one of those numbers and simulate a few years: with a lower bar and a
   smaller push the same beat fired 165 times a year.
5. **Trusting a queued beat to keep its people.** A queued beat keeps the people of the beat that
   queued it only while they still fit the role's `where` and `rel`; someone who no longer fits is
   replaced by a fresh cast, and with nobody to replace them the beat is dropped. So a follow-up
   that must be about the same two people should not filter on something the first beat changes.
   A queued beat ignores `max`: guard it with a flag. A ripple raised by the last beat of a night
   still gets its answer (the night runs one beat longer, three at most); one raised by the `outro`
   is answered after the night, where only a plain answer can play (see 6).
6. **One ripple answer winning every time.** The heaviest castable answer plays, and ties go to
   file order. Give each scene a `when.chance` and a `cooldownDays` so they take turns, and always
   keep one plain answer: no player role, no `when`, no cooldown. Outside a night it is the only
   kind that can play. Its roles ask for nobody in particular (every house-warning answer once
   needed the host in the room, and on the nights the host had gone to bed the warning came with
   no scene), and it has `max` 3: a beat plays once a night unless `max` says otherwise, and a
   `ripple` effect can raise an event the night has already had.
7. **A phase or a room in an overlay.** An overlay beat with a `phase` only joins nights that have
   a phase of that name; ask the clock instead. Do not name rooms: the same line has to read right
   at the house, a bar and a festival.
8. **A tag beat with no understudy.** The shots that start the party were written for whoever is
   tagged `shot_maker`. With that person absent, or playing, the night had no opening. Write the
   untagged version first (`hp_shots_improvised`), then the bonus.
9. **A chat line on a short cooldown.** Chat text has one wording; narration has variants. One
   day-of reminder with `cooldownDays: 6` fired 77 times in two simulated years. Chat beats rest
   two to four weeks.
10. **Forgetting that packs share the world.** Morning-after cleanup in the ambient pack took `mess`
    so low that the dog-chaos ripple (mess 60) never fired at a party again. After changing one
    pack, simulate all of them. The same goes for a `{host}` line: it is skipped when the player is
    the host, so write the beat for that morning too.

## The voice

Specific, dry, fond of these people, and not cleaned up. One concrete image and one consequence per
beat. Narration is one or two sentences in the present tense. Chat is short, lowercase, no full
stop, and sounds typed. Use the place: the heat, the lovebugs, the afternoon storm, the walk from
the garage to the pool, the neighbors, game days.

- *"{s} lines up shots down the length of the kitchen island without a word, slides the first one
  to the far end, and waits. That is the starting gun."* One image, one consequence, and the line
  never explains the person: the tag cast them, the action shows them.
- *"{a} and {b} keep ending up in the same corner of {venue}. Neither of them is arranging it. Both
  of them are arranging it."* It says the thing by contradicting itself. No adjectives.
- *"the kitchen floor is sticky in a way i can hear. cleanup at noon. everybody who lives here, no
  exceptions"* A detail nobody would invent, then what it costs. It reads like a text.
- *"you're right and i fucking hate it"* Swearing where a friend would swear, as the punchline, not
  as decoration.
- *"It rains for exactly eleven minutes, hard enough to flood the end of the driveway, and then the
  sun comes back out like nothing happened."* A number, and a thing that only happens here.

What does not work: adjectives doing the job of an image ("an epic night"), a joke that needs a
real song or a real celebrity, a line that tells the player what they feel, and anything a person
in the cast would be hurt to read about themselves.

## Ground rules, as a checklist

The cast are the owner's real friends. Before a pack goes in:

- [ ] No cast name or id anywhere. People appear through roles: a tag, a trait, a relationship,
      `host`, `owner`, `bridge`, `pet`, `namesake`. Nothing is written "for" one person.
- [ ] No gendered words for anyone: names, they, partner. (The validator rejects he, she, him, her,
      his, hers, himself, herself, boyfriend, girlfriend, and bf, gf, hes, shes, wingman and the
      plurals.) A role anyone can fill gets a neutral word: hype person, the bad cop.
- [ ] The player never acts or speaks on their own. Narration says what happens around "you";
      anything the player does is an option or a reply. The player's own attraction and status
      change only inside an option or a reply. Beat narration and prompts do not say what the
      player said, did, checked, knew or wanted ("You have checked." is out; "{a} has been short
      with you all night" is in), and do not claim history the save does not have: gate "the same
      argument for weeks" on real numbers (`rel: tension`) or do not write it.
- [ ] Not every player lives at the house. A line that says "you live here" or "your house" needs
      `when: { "playerIs": "resident" }` (or `owner`), or goes in the `house` chat, which a
      non-resident player never sees. A namesake beat about "the other one" keeps the player out
      of it (`rel: [{ "with": "player", "namesakeOf": false }]`).
- [ ] Romance: `canRomance: true` on every new pairing (or an existing status or attraction, which
      only exist where the rules allow). Never family, never the pet. The protected couple appears
      only in warm beats about the two of them (`where: { "protected": true }`), and every other
      romance role keeps them out with `single: true` or `protected: false`. The person somebody is
      jealous of is a `rival` (`rel: [{ "with": "b", "rival": true }]`, and tag the beat
      `jealousy`): never a sibling, never someone out of romance. A reaction that can leave anyone
      `flirty` has `needs: { "romance": true }` and an `otherwise` that turns it down.
- [ ] Adult and uncensored: swearing, crude jokes, roasting, drinking, weed, hookups talked about
      the next morning. Still out: explicit sexual description, slurs, anything coercive, anything
      harder than weed, violence past a shove, and anyone driving after drinking or smoking. There
      is a sober driver (the prop `ride`) or a rideshare, always. The role that gets `ride` asks for
      `drunk: [0, 7]`; a role that goes to the drunkest person, or that is handed a drink, asks for
      `noProp: "ride"`. The engine keeps the driver sober and takes `ride` away from anyone who
      drinks anyway.
- [ ] A ripple answer never raises its own tag, or a tag whose answer raises it back.
- [ ] Real places are fine. No real people outside the cast, no real artists, bands or song titles,
      no real app names.
- [ ] The test for a joke: would these friends say it to each other's faces.

## Small conventions

- Props read by more than one pack: `ride` (staying sober to drive tonight) and `costume`.
- Who texts: a role cast at random that sends a chat line is drawn by `10 + chatty`, so the
  talkative do most of the texting. A loud or long line of generic chatter also says
  `where: { "notTag": "quiet" }`: the seed says some people do not say much.
- The morning after: whoever posts about last night, is tagged in it or checks on the player asks
  `where: { "wasThere": true }`; "i wasn't even there" asks `wasThere: false`; a retelling of last
  night recalls with `maxAgeDays: 1`, or it retells something from October in March.
- Hookups are talked about the next morning, never shown. A night beat where two people who can
  romance (`canRomance`, both `single`, already into each other) leave together or vanish leaves a
  memory tagged `hookup` naming both; `amb_after_hookup_talk` recalls it the next day and the one who
  texts is one of the two. The chat speculates and roasts; nothing behind the door is described.
- The planner's flags keep its promises: a beat about strangers or late walk-ins asks
  `notFlags: ["invite_only"]`, a beat about someone posting the address asks `notFlags: ["posted"]`,
  and `owner_wary`, `neighbors_warned` and `extra_<name>` are there to be read. A road trip that
  ends the night sets the flag `left_on_trip`; an outro that describes the house asks
  `notFlags: ["left_on_trip"]`, because the player is not there to see it.
- The generic tables in `lines.json` go to whoever the engine picks, so every line fits every
  sender. `feed.npc` is also said by people in the picture and people who were there ("why was i
  not invited" is out); `rsvp.*` can come from the house owner or go to them as the planner ("is
  this cleared with the house" is out). A line that only fits some senders belongs in a beat, where
  a role can filter for it.
- A road trip says who is driving in its own text: a role with `hasProp: "ride"`, a rideshare, or
  "nobody can drive tonight" and the plan moves to the morning. An option that takes the player
  along, and its memory, say it too.
- Flags belong to the night. Prefix an overlay's flags (`rom_fight`) so they cannot collide.
- Ids are prefixed by pack: `hp_`, `rom_`, `amb_`, `rip_`.
- The simulator's player has habits (some saves say yes to everything, some no), because even
  picks almost never walk a long arc. A beat deep in an arc may still never fire in 40 runs: prove
  it with a scripted test, the way `content.test.mjs` walks the romance arcs.
