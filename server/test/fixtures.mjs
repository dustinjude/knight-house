// A small made-up cast and a small set of content, shaped exactly like data/cast_seed.json and
// data/scenarios/**, so the engine tests never depend on the real files (which other work is still writing).
import { beginRun, createDirector, finishRun, playBeatById, renderText, styleChat } from '../director-core.mjs';

const person = (id, name, extra = {}) => ({
  id, name, group: 'home_crew', isResident: false, bedroomNumber: null, familyLinks: [], relationshipLinks: [],
  archetype: 'unassigned', recklessLevel: 50, loyaltyBaseline: 50, rig: 'metahuman', rigTier: 'variant', metaHumanPreset: `MH_${id}`,
  ...extra,
});

// 14 people and a dog: an owner with a seed partner, a bridge to a second group, one family pair with
// an alliance, one seed friendship, and two people called Sam.
export function fixtureCast() {
  return {
    version: 2,
    playerSelection: { mode: 'choose_at_new_game', eligible: 'residents' },
    playerCharacterId: null,
    residentsConfirmed: true,
    house: { ownerId: 'olive', petId: 'biscuit', bedroomCount: 4, petKind: 'Corgi' },
    groups: [
      { id: 'home_crew', label: 'Home crew' },
      { id: 'dex_crew', label: "Dex's other friends", bridgeCharacterId: 'dex' },
    ],
    characters: [
      person('olive', 'Olive', { isResident: true, bedroomNumber: 1, roles: ['house_owner'], relationshipLinks: [{ id: 'pax', relation: 'partner' }] }),
      { ...person('biscuit', 'Biscuit', { isResident: true, roles: ['house_pet'], loyaltyBaseline: 100 }), rig: 'quadruped_dog' },
      person('pax', 'Pax', { isResident: true, bedroomNumber: 1, relationshipLinks: [{ id: 'olive', relation: 'partner' }] }),
      person('remy', 'Remy', {
        isResident: true, bedroomNumber: 2, textStyle: 'caps',
        lore: 'Games all night, quotes films nobody else has seen, never turns down a smoke.',
        tags: ['stoner', 'gamer'], traits: { reckless: 80, chatty: 85 },
      }),
      person('juno', 'Juno', { isResident: true, bedroomNumber: 3, tags: ['hippie', 'free_spirit'], traits: { chill: 30 } }),
      person('theo', 'Theo', { isResident: true, bedroomNumber: 4, tags: ['adventurer'], recklessLevel: 72 }),
      person('dex', 'Dex', {
        roles: ['group_bridge'], bridgesGroups: ['home_crew', 'dex_crew'],
        tags: ['shot_maker', 'down_for_anything'], friendLinks: [{ id: 'milo', over: 'hip hop and music' }],
      }),
      person('milo', 'Milo', { tags: ['raver', 'always_out'], textStyle: 'stretch' }),
      person('sam_home', 'Sam', { disambiguation: 'Sam (home crew)' }),
      person('nico', 'Nico', { tags: ['flirt', 'shy'], textStyle: 'lower' }),
      person('ivy', 'Ivy', { textStyle: 'proper' }),
      person('wren', 'Wren', { group: 'dex_crew', familyLinks: [{ id: 'lark', relation: 'sibling', alliance: true }] }),
      person('lark', 'Lark', { group: 'dex_crew', familyLinks: [{ id: 'wren', relation: 'sibling', alliance: true }] }),
      person('sam_dex', 'Sam', { group: 'dex_crew', disambiguation: "Sam (Dex's crew)" }),
      person('kit', 'Kit', { group: 'dex_crew', textStyle: 'emoji' }),
    ],
  };
}

export const HUMANS = ['olive', 'pax', 'remy', 'juno', 'theo', 'dex', 'milo', 'sam_home', 'nico', 'ivy', 'wren', 'lark', 'sam_dex', 'kit'];
export const RESIDENTS = ['olive', 'pax', 'remy', 'juno', 'theo'];
export const EVERYONE = ['olive', 'biscuit', ...HUMANS.slice(1)];

const venues = () => [
  { id: 'home', name: 'the house', kind: 'house', area: 'east_side', spots: ['garage', 'kitchen island', 'pool deck', 'firepit'], palette: ['#ff3d9a', '#2de2e6'], emoji: '🏠', ueLevel: 'L_Home' },
  { id: 'pub', name: 'the corner pub', kind: 'bar', area: 'campus', spots: ['bar', 'patio', 'back booth'], palette: ['#ffc904', '#1b1b1b'], emoji: '🍺', ueLevel: 'L_Pub' },
];

// 2025-08-18 is a Monday. Day 3 is the first Thursday, day 4 the first Friday, day 74 is Halloween.
const calendar = () => ({
  startDate: '2025-08-18', endDate: '2026-05-10',
  weekly: [
    { weekday: 'thu', tags: ['bar_night'] },
    { weekday: 'fri', tags: ['house_party_night'] },
    { weekday: 'sat', tags: ['house_party_night'] },
  ],
  dates: [{ date: '2025-10-31', tags: ['halloween'], label: 'Halloween' }],
  ranges: [
    { from: '2025-08-18', to: '2025-08-24', tags: ['welcome_week'], label: 'Welcome Week' },
    { from: '2025-08-18', to: '2025-12-06', tags: ['fall_term'] },
  ],
});

const three = (a, b, c) => [a, b, c];

const lines = () => ({
  gossip: {
    share: three('ok do not repeat this but {rumor}', 'you did not hear this from me but {rumor}', 'so apparently {rumor}'),
    replies: { keep_quiet: 'not saying a word', pass_it_on: 'oh everyone is hearing about this', tell_them: 'they should hear it from a friend' },
    afterKeepQuiet: three('knew i could trust you', 'this is why i tell you shit', 'vault. love that'),
    afterPassItOn: three('you are the worst. i love it', 'well that is everywhere by tomorrow', 'chaos. ok'),
    afterTellThem: three('wait you are telling {a}?? i am so dead', 'cool cool cool so {a} knows it came from me', 'fuck. fine. probably fair'),
  },
  rsvp: {
    yes: three('i am there', 'obviously yes', 'say less'),
    maybe: three('maybe, depends how wrecked i am from work', 'put me down as a soft yes', 'i will try'),
    no: three('cannot make it', 'not this time', 'i am out, have fun'),
    yesBecause: {
      partner: three('{a} is going so i am going', 'i go where {a} goes', '{a} already said yes for both of us'),
      family: three('{a} is making me come', 'if {a} is in i am in', '{a} said i have to'),
      friend: three('{a} is going? then yes', 'ok if {a} is there i am there', 'only because {a} asked'),
      special: three('it is {date}, of course i am coming', 'not missing {date}', '{date} at {venue}? yes'),
    },
    noBecause: {
      beef: three('not if {a} is going to be there', 'i am not doing a whole night of {a}', 'pass. you know why'),
      exes: three('{a} will be there so no', 'too soon to be in a room with {a}', 'i am good, tell {a} hi i guess'),
      busy: three('i have a thing', 'working, sorry', 'buried this week'),
      otherGroup: three('i barely know anyone there', 'that is more your crowd', 'not without the others'),
    },
  },
  owner: {
    fine: three('fine by me, just keep it out of my room', 'go for it', 'yes. clean up after'),
    wary: three('ok but if the neighbours text me it is over', 'fine. small. i mean it', 'you get one warning tonight'),
    no: three('absolutely not this week', 'no. the house needs a night off', 'not happening, ask me next week'),
  },
  freeText: {
    question: three('good question, no idea', 'ask {host}', 'probably? do not quote me'),
    positive: three('love that', 'this is why we keep you around', 'ok that is actually sweet'),
    negative: three('damn ok', 'who pissed in your cereal', 'noted'),
    hype: three('LETS GO', 'i am already in the car', 'say when'),
    other: three('lol', 'sure', 'anyway'),
  },
  feed: {
    comments: {
      hype: { label: '🔥🔥🔥', says: three('you know it', 'we went stupid', 'next one is bigger') },
      tease: { label: 'who let you post this', says: three('jealousy is ugly', 'delete your comment', 'you were there too') },
      support: { label: 'love this', says: three('love you', 'stop i am crying', 'best night') },
    },
    npc: three('this is a crime scene', 'i need the full story', 'not the flash on'),
  },
  system: { joined: '{a} joined', left: '{a} left' },
});

// A reaction rule from three lines per voice: [warm, neutral, cold].
const reaction = (target, deltas, { says, thinks, moods, crowd, tweak = [{}, {}, {}], ...rest }) => ({
  target, deltas,
  byDisposition: Object.fromEntries(['warm', 'neutral', 'cold'].map((read, i) => [read, { dialogue: [says[i]], thought: [thinks[i]], mood: moods[i], ...tweak[i] }])),
  bystander: Object.fromEntries(['warm', 'neutral', 'cold'].map((read, i) => [read, [crowd[i]]])),
  ...rest,
});

// One rule per way of finding a target (explicit, host, owner, pet, nearest), and the ones the mini-games call.
const reactions = () => ({
  freeTextKeywords: {
    positive: ['love', 'love you', 'thanks', 'the best', 'proud', '🫶'],
    negative: ['hate', 'sucks', 'over it', 'fuck this', 'pissed', '🙄'],
    hype: ['lets go', "let's go", 'shots', 'party', 'fuck yeah', 'pregame', '🔥'],
  },
  events: {
    spilled_drink: {
      target: 'explicit',
      deltas: { trust: -2, drama: 1, partyEnergy: -1, mess: 3 },
      byDisposition: {
        warm: { dialogue: ['You are so lucky I like you.'], thought: ['I have done worse to {actor}.'], mood: 'amused', trust: 1 },
        neutral: { dialogue: ['That was a full drink.'], thought: ['I am going to smell like this all night.'], mood: 'annoyed' },
        cold: { dialogue: ['Of course it was you.'], thought: ['{actor} did not even look sorry.'], mood: 'salty', trust: -3, drama: 2 },
      },
      bystander: { warm: ['Party foul. We forgive you.'], neutral: ['Somebody get {target} a towel.'], cold: ['{actor} strikes again.'] },
      ripple: { tag: 'Event.KelseyHouseWarning', when: { world: { houseHeat: [65, 100] } } },
      memory: '{actor} spilled a drink on {target}',
    },
    broke_item: reaction('host', { trust: -3, drama: 2, houseHeat: 4, mess: 4 }, {
      says: ['It is fine. It is a lamp. I will be mad tomorrow.', 'Are you kidding me. That was not cheap.', 'Get out of my kitchen.'],
      thinks: ['Deep breaths. {actor} is paying for it.', 'Every single party.', 'I knew {actor} was a mistake.'],
      moods: ['tired', 'annoyed', 'salty'],
      crowd: ['It was ugly anyway.', 'Nobody tell {target}. Oh. Too late.', 'And that is why {actor} drinks out of plastic.'],
      memory: '{actor} broke something at {venue}',
    }),
    late_rent: reaction('owner', { trust: -2, loyalty: -1, drama: 1 }, {
      says: ['Just get it to me this week, ok.', 'This is the second time.', 'Rent is not a suggestion.'],
      thinks: ['{actor} is good for it. Probably.', 'I hate having this talk.', 'One more and {actor} is out.'],
      moods: ['tired', 'annoyed', 'salty'],
      crowd: ['Venmo exists, just saying.', 'Awkward. I am going to go be somewhere else.', 'Wow. Bold of {actor}.'],
      memory: '{actor} was late on rent',
    }),
    pet_fed: reaction('pet', { trust: 3 }, {
      says: ['*{pet} does a full-body wag and nearly takes out a chair*', '*{pet} inhales the bowl and looks up for more*', '*{pet} sniffs the bowl, sniffs you, and allows it*'],
      thinks: ['Favorite person. Confirmed.', 'More? Is there more?', 'Food is food.'],
      moods: ['happy', 'happy', 'chill'],
      crowd: ['Well, you are the favorite now.', 'Did {pet} already eat? Nobody checks the board.', 'Buying the dog. Classic {actor}.'],
      memory: '{actor} fed {pet}',
    }),
    made_shots: reaction('nearest', { trust: 1, partyEnergy: 5, mess: 1 }, {
      says: ['Fuck yes. Line them up.', 'What is in this. Do not tell me.', 'I am not drinking anything you poured.'],
      thinks: ['This is why {actor} gets invited.', 'This is going to hurt tomorrow.', 'Hard pass.'],
      moods: ['hyped', 'hyped', 'chill'],
      crowd: ['Shots! Kitchen! Now!', 'Is that the good bottle?', 'Great, {actor} is bartending.'],
      tweak: [{ trust: 1 }, {}, { trust: -1 }],
      ripple: { tag: 'Event.CrowdSurge', when: { world: { partyEnergy: [75, 100] } } },
      memory: '{actor} poured a round of shots for everybody at {venue}',
    }),
    beer_pong_win: reaction('nearest', { trust: 1, partyEnergy: 3, campusRep: 1 }, {
      says: ['Run it back. Right now.', 'Fine. That was a good shot.', 'You got lucky and you know it.'],
      thinks: ['{actor} is annoyingly good at this.', 'I want a rematch.', 'I am never hearing the end of this.'],
      moods: ['hyped', 'amused', 'salty'],
      crowd: ['That is the table. Who has next?', 'I saw the elbow. I am just saying.', '{actor} is going to be unbearable.'],
      tweak: [{ trust: 1 }, {}, { trust: -1, drama: 1 }],
      memory: '{actor} won at beer pong at {venue}',
    }),
    beer_pong_loss: reaction('nearest', { partyEnergy: 1, campusRep: -1 }, {
      says: ['Good game. You are buying the next rack.', 'Sit down. Winners stay.', 'That was embarrassing to watch.'],
      thinks: ['Still fun to play with {actor}.', 'Easy.', 'Deserved.'],
      moods: ['amused', 'amused', 'amused'],
      crowd: ['You will get them next time.', 'Next!', 'Back of the line, {actor}.'],
      memory: '{actor} lost at beer pong at {venue}',
    }),
    dj_drop_hit: reaction('nearest', { trust: 1, partyEnergy: 5, campusRep: 1 }, {
      says: ['Holy shit. Do that again.', 'Ok. That one was good.', 'Even a broken clock.'],
      thinks: ['{actor} has been practicing.', 'Did not expect that.', 'Fine. It was good.'],
      moods: ['hyped', 'hyped', 'chill'],
      crowd: ['The whole room felt that.', 'Who is on the decks?', 'Do not tell {actor} it was good.'],
      memory: '{actor} hit a perfect drop on the decks at {venue}',
    }),
    dj_trainwreck: reaction('nearest', { drama: 1, partyEnergy: -4, campusRep: -1 }, {
      says: ['We do not talk about that one.', 'What the fuck was that.', 'Get off the decks.'],
      thinks: ['Happens to everybody.', 'My ears.', 'Knew it.'],
      moods: ['amused', 'annoyed', 'salty'],
      crowd: ['Shake it off, keep going.', 'Was that on purpose?', 'Somebody take the aux back.'],
      memory: '{actor} trainwrecked a mix at {venue}',
    }),
    dj_request_played: reaction('explicit', { trust: 2, partyEnergy: 2 }, {
      says: ['That is my song! I love you!', 'Oh nice, thanks.', 'Took you long enough.'],
      thinks: ['{actor} listens.', 'Good.', 'Whatever.'],
      moods: ['hyped', 'happy', 'chill'],
      crowd: ['Ok {target} is going off.', 'Who asked for this?', 'Of course {target} gets a request.'],
      tweak: [{ trust: 2 }, {}, {}],
      memory: '{actor} played the song {target} asked for',
    }),
    dj_request_ignored: reaction('explicit', { trust: -2, drama: 1 }, {
      says: ['You are really not playing it? Rude.', 'I asked an hour ago.', 'Forget it.'],
      thinks: ['I will ask again in ten minutes.', 'Cool. Ignored.', 'Noted, {actor}.'],
      moods: ['amused', 'annoyed', 'salty'],
      crowd: ['Just play the song.', '{target} has asked like four times.', 'Booth is closed, apparently.'],
      memory: '{actor} ignored a song request from {target}',
    }),
  },
});

const housePartyBeats = () => [
  {
    id: 'hp_shots', phase: ['pregame', 'peak'], weight: 3,
    roles: { a: { where: { tag: 'shot_maker' } } },
    narration: ['{a} lines up shots on the kitchen island like it is a paid position.', '{a} is pouring. Nobody asked what is in them.'],
    chat: [{ thread: 'event', from: 'a', text: 'shots. kitchen. now' }],
    effects: [{ op: 'world', partyEnergy: 8 }, { op: 'char', who: 'a', drunk: 6, mood: 'hyped' }],
  },
  {
    id: 'hp_shots_fallback', phase: ['pregame', 'peak'], weight: 1,
    roles: { a: { where: { trait: { reckless: [50, 100] } } } },
    narration: ['{a} finds the good bottle {host} was hiding and announces a toast to nothing.'],
    effects: [{ op: 'world', partyEnergy: 5 }],
  },
  {
    id: 'hp_aux_war', phase: ['peak', 'late'], weight: 3, tags: ['drama'], cooldownDays: 2,
    roles: {
      a: { where: { trait: { reckless: [40, 100] } } },
      b: { rel: [{ with: 'a', tension: [0, 100] }], pick: { by: 'tension:a', order: 'max' } },
    },
    narration: ['{a} unplugs the aux halfway through a song. {b} was not done with that song.'],
    chat: [{ thread: 'event', from: 'b', text: 'who the fuck touched the aux' }],
    feed: [{ from: 'a', kind: 'story', caption: 'taking requests (no)', tags: ['aux'] }],
    effects: [{ op: 'pair', a: 'a', b: 'b', tension: 8 }, { op: 'world', partyEnergy: -5, drama: 3 }],
  },
  {
    id: 'hp_backup', phase: ['peak'], weight: 2, tags: ['drama'],
    roles: { p: { who: 'player' }, a: {}, b: { rel: [{ with: 'a', sameGroup: true }] } },
    narration: ['{a} and {b} are arguing about whose turn it is on the table, and both of them turn to you.'],
    choice: {
      prompt: '{a} is looking at you for backup.',
      options: [
        {
          id: 'back_a', label: 'Back {a} up', tone: 'loyal',
          narration: 'You say {a} called next. {b} stares at you like you just sold the house.',
          chat: [{ thread: 'event', from: 'b', text: 'wow ok. noted' }],
          effects: [{ op: 'pair', a: 'p', b: 'a', trust: 6 }, { op: 'pair', a: 'p', b: 'b', tension: 5 }],
        },
        { id: 'stay_out', label: 'Stay out of it', tone: 'chill', effects: [{ op: 'world', drama: -1 }] },
      ],
    },
  },
  {
    id: 'hp_pool_shoe', phase: ['peak', 'late'], weight: 2, tags: ['chaos'],
    roles: { a: { pick: { by: 'drunk', order: 'max' } } },
    narration: ['{a} loses a shoe in the pool and decides the other one should go in after it.'],
    effects: [
      { op: 'memory', text: '{a} lost a shoe in the pool', who: ['a'], tags: ['embarrassing'], weight: 2 },
      { op: 'moment', caption: '{a} vs the pool', about: ['a'], risk: 'embarrassing' },
      { op: 'world', mess: 6 },
    ],
  },
  {
    id: 'hp_remember', phase: ['pregame', 'peak'], weight: 2, tags: ['wholesome'],
    roles: { a: {}, b: {} },
    recall: { role: 'a', tags: ['embarrassing'] },
    narration: ['{b} brings up, again, that {memory}. {a} takes it well, considering.'],
    chat: [{ thread: 'event', from: 'b', text: 'never forget that {memory}' }],
    effects: [{ op: 'pair', a: 'a', b: 'b', trust: 2 }],
  },
  {
    id: 'hp_hookup_rumor', phase: ['late'], weight: 2, tags: ['romance', 'late'],
    roles: {
      a: { where: { single: true } },
      b: { where: { single: true }, rel: [{ with: 'a', canRomance: true }] },
      w: {},
    },
    narration: ['{a} and {b} have been gone a suspiciously long time. {w} clocks it first.'],
    effects: [
      { op: 'pair', a: 'a', b: 'b', attraction: 10, attractionBack: 10 },
      { op: 'rumor', text: '{a} and {b} disappeared together for an hour', about: ['a', 'b'], valence: -0.4, juicy: 2, witnesses: ['w'] },
    ],
  },
  {
    id: 'hp_dog_pizza', weight: 2, tags: ['pet', 'chaos'], max: 2,
    roles: { d: { who: 'pet' }, a: { who: 'resident' } },
    narration: ['{d} has found the pizza boxes. {a} is negotiating. {pet} is winning.'],
    effects: [{ op: 'world', mess: 4 }, { op: 'pair', a: 'a', b: 'd', trust: 2 }],
  },
  {
    id: 'hp_garage_circle', phase: ['late'], weight: 3, tags: ['wholesome', 'late'],
    roles: { a: { where: { tag: 'stoner' } }, b: {} },
    narration: ['The night ends where it always does: a circle in the garage. {a} is holding court and {b} cannot stop laughing.'],
    chat: [{ thread: 'event', from: 'a', text: 'garage. bring the lighter i know one of you fuckers has it' }],
    effects: [{ op: 'pair', a: 'a', b: 'b', trust: 4 }, { op: 'char', who: 'b', mood: 'happy' }],
  },
  {
    id: 'hp_drink', phase: ['pregame', 'peak'], weight: 2, max: 2,
    roles: { a: { where: { noProp: 'drink' } } },
    narration: ['{a} has committed to {a.drink} for the night and will not be taking questions.'],
    effects: [{ op: 'prop', who: 'a', key: 'drink', oneOf: ['the mystery punch', 'warm beer from the garage fridge', 'something blue'] }],
  },
  {
    id: 'hp_drink_callback', phase: ['late'], weight: 2,
    roles: { a: {}, b: {} },
    narration: ['{a} is still on {a.drink}. {b} has started calling it a lifestyle.'],
    chat: [{ thread: 'event', from: 'b', text: 'somebody take {a.drink} away from {a}' }],
  },
  {
    id: 'hp_loud', phase: ['peak'], weight: 2,
    narration: ['Somebody finds the volume knob and the whole street finds out.'],
    effects: [{ op: 'world', houseHeat: 12, partyEnergy: 6 }],
  },
  {
    id: 'hp_owner_warning', ripple: 'Event.KelseyHouseWarning',
    roles: { h: { who: 'host' } },
    narration: ['{h} appears in the doorway with a phone in one hand. The neighbours have been texting.'],
    chat: [{ thread: 'house', from: 'h', text: 'turn it down or everyone is out. i am not joking' }],
    effects: [{ op: 'world', partyEnergy: -8 }, { op: 'flag', set: 'warned' }],
  },
];

const housePartyPack = () => ({
  id: 'house_party', title: 'House party', kind: 'party', venue: 'home', hosted: true, chatName: 'tonight 🏠',
  offer: { tags: ['house_party_night', 'welcome_week', 'halloween'], weight: 3, blurbs: three('People are already asking what tonight is.', 'The garage table is set up. That is a decision.', 'Something is happening at {venue} tonight.') },
  cast: { base: 'residents', size: [8, 12], crossGroup: 0.5, pet: true },
  start: 1260, energyStart: 40,
  phases: [
    { id: 'pregame', label: 'Pregame', beats: [2, 2], minutesPerBeat: 20, narration: ['The pregame starts in the garage, like it always does.'] },
    { id: 'peak', label: 'Peak', beats: [3, 4], minutesPerBeat: 25 },
    { id: 'late', label: 'Late', beats: [2, 2], minutesPerBeat: 30 },
  ],
  intro: { narration: ['Cars are stacking up on the street outside {venue}.'], effects: [{ op: 'world', mess: 2 }] },
  outro: {
    id: 'hp_outro', narration: ['The last people drift out. The kitchen looks like evidence.'],
    effects: [{ op: 'world', mess: 8 }, { op: 'offer', scenario: 'diner_run', days: 1 }],
  },
  beats: housePartyBeats(),
});

const pubNightPack = () => ({
  id: 'pub_night', title: 'Pub night', kind: 'bar', venue: 'pub',
  offer: { tags: ['bar_night', 'any'], weight: 1, blurbs: three('Cheap pitchers at {venue}.', 'Somebody always ends up at {venue}.', 'It is a pub night. Rideshare is already booked.') },
  cast: { base: 'main_crew', size: [5, 8], crossGroup: 0.3 },
  start: 1200, energyStart: 35,
  phases: [
    { id: 'first_round', label: 'First round', beats: [2, 2] },
    { id: 'last_call', label: 'Last call', beats: [2, 3], minutesPerBeat: 30 },
  ],
  beats: [
    {
      id: 'pn_round', weight: 3, max: 2,
      roles: { a: { pick: { by: 'trait.social', order: 'max' } } },
      narration: ['{a} comes back from the bar with a round nobody ordered.', '{a} buys a round and makes sure everyone knows it.'],
      effects: [{ op: 'world', partyEnergy: 6 }, { op: 'char', who: 'a', mood: 'proud' }],
    },
    {
      id: 'pn_booth', weight: 2, max: 2,
      roles: { a: {}, b: { rel: [{ with: 'a', trust: [40, 100] }] } },
      narration: ['{a} and {b} take over the {spot} and refuse to give it up.'],
      chat: [{ thread: 'crew', from: 'a', text: 'we have the {spot}. come find us' }],
      effects: [{ op: 'pair', a: 'a', b: 'b', trust: 3 }],
    },
    {
      id: 'pn_ride', phase: ['last_call'], weight: 2,
      roles: { a: { where: { trait: { chill: [25, 100] } } } },
      narration: ['{a} is already ordering the rideshare. Nobody here is driving and everybody knows it.'],
      feed: [{ from: 'a', kind: 'story', caption: 'the walk of fame to the rideshare', tags: ['ride'] }],
      effects: [{ op: 'world', campusRep: 1 }],
    },
    {
      id: 'pn_dm', weight: 1, max: 2,
      roles: { a: { pick: { by: 'trust:player', order: 'max' } } },
      chat: [{
        thread: 'dm:a', from: 'a', text: 'are you actually having fun or should we bail',
        replies: [
          { id: 'stay', label: 'one more round', tone: 'hype', effects: [{ op: 'pair', a: 'player', b: 'a', trust: 2 }], then: [{ thread: 'dm:a', from: 'a', text: 'ok one more. you are buying' }] },
          { id: 'bail', label: 'get me out of here', tone: 'honest', effects: [{ op: 'pair', a: 'player', b: 'a', trust: 3 }] },
        ],
      }],
    },
  ],
});

// Never on the calendar: only the house party's outro puts it on the menu, for the day after.
const dinerRunPack = () => ({
  id: 'diner_run', title: 'Diner run', kind: 'hangout', venue: 'pub',
  offer: { tags: [], blurbs: three('Everybody needs grease. Somebody sober is driving.', 'Hangover breakfast, at four in the afternoon.', 'The group chat has voted: food.') },
  cast: { base: 'small', size: [4, 6] },
  start: 960,
  phases: [{ id: 'booth', label: 'The booth', beats: [2, 2] }],
  beats: [
    {
      id: 'dr_order', weight: 2,
      roles: { a: { pick: { by: 'trust:player', order: 'max' } } },
      narration: ['{a} orders for the table without asking. Nobody argues.'],
      effects: [{ op: 'pair', a: 'a', b: 'player', trust: 2 }],
    },
    {
      id: 'dr_recap', weight: 2,
      roles: { a: {}, b: {} },
      narration: ['{a} and {b} piece last night together from two phones and a receipt.'],
      effects: [{ op: 'pair', a: 'a', b: 'b', trust: 3 }],
    },
  ],
});

const overlayPack = () => ({
  id: 'ov_messy', kind: 'overlay', into: ['party', 'bar'], share: 0.25,
  beats: [
    {
      id: 'ov_wrong_sam', weight: 2, tags: ['drama'],
      roles: { a: { who: 'namesake' }, b: {} },
      narration: ['{b} yells for {a} and the wrong one turns around. {a.full} is used to it by now.'],
      effects: [{ op: 'pair', a: 'a', b: 'b', tension: 2 }],
    },
    {
      id: 'ov_bridge_intro', weight: 1,
      // The bridge has to be in the room to drag anyone anywhere: a role with present, not a bare {bridge}.
      roles: { br: { who: 'bridge', where: { present: true } }, a: { who: 'group:dex_crew' }, b: { who: 'group:home_crew' } },
      narration: ['{br} drags {a} across the room to meet {b}. It mostly works.'],
      effects: [{ op: 'pair', a: 'a', b: 'b', trust: 4 }],
    },
  ],
});

const ambientPack = () => ({
  id: 'amb_home', kind: 'ambient',
  beats: [
    {
      id: 'amb_dishes', weight: 2, cooldownDays: 2, when: { slot: ['morning', 'afternoon'] },
      roles: { a: { who: 'resident' } },
      chat: [{ thread: 'house', from: 'a', text: 'whoever left the pan in the sink, i know where you sleep' }],
      effects: [{ op: 'world', mess: -3 }],
    },
    {
      id: 'amb_plans', weight: 2, cooldownDays: 1,
      roles: { a: {} },
      chat: [{ thread: 'crew', from: 'a', text: 'what are we doing tonight and do not say nothing' }],
    },
    {
      id: 'amb_walk', weight: 1, cooldownDays: 2, when: { slot: 'evening' },
      roles: { a: { who: 'resident' } },
      narration: ['{a} takes {pet} around the block. The {pet.kind} comes back with a stick twice the right size.'],
      effects: [{ op: 'pair', a: 'a', b: 'pet', trust: 2 }],
    },
    {
      id: 'amb_hungover', weight: 3, when: { after: { kinds: ['party'], hosted: true } },
      roles: { a: { who: 'resident', pick: { by: 'drunk', order: 'max' } } },
      narration: ['The house wakes up slowly. {a} is on the couch under a blanket that is not theirs.'],
      chat: [{ thread: 'house', from: 'a', text: 'never again. who is getting food' }],
      effects: [{ op: 'world', mess: -2 }],
    },
    {
      id: 'amb_bar_story', weight: 3, when: { after: { kinds: ['bar'] } },
      roles: { a: {} },
      chat: [{ thread: 'crew', from: 'a', text: 'i am never drinking again. see you thursday' }],
    },
  ],
});

const ripplePack = () => ({
  id: 'rip_answers', kind: 'ripple',
  beats: [
    {
      id: 'rip_house_warning', ripple: 'Event.KelseyHouseWarning', weight: 1,
      narration: ['A porch light comes on next door and stays on.'],
      effects: [{ op: 'world', partyEnergy: -4 }],
    },
    {
      id: 'rip_surge', ripple: 'Event.CrowdSurge',
      narration: ['The whole room is jumping. Something falls off a shelf and nobody stops.'],
      effects: [{ op: 'world', mess: 5 }],
    },
    {
      id: 'rip_clash', ripple: 'Event.CrossGroupClash',
      roles: { a: { who: 'group:home_crew' }, b: { who: 'group:dex_crew' } },
      narration: ['It splits down the middle: {a} on one side, {b} on the other, and nobody remembers how it started.'],
      effects: [{ op: 'world', drama: 4 }],
    },
    {
      id: 'rip_pet', ripple: 'Event.GrizzlyChaos', tags: ['pet'],
      narration: ['{pet} takes a lap through the mess at full speed with something stolen. The {pet.kind} has never been happier.'],
      effects: [{ op: 'world', mess: 4, partyEnergy: 5 }],
    },
    {
      id: 'rip_road_trip', ripple: 'Event.SpontaneousRoadTrip',
      roles: { a: {} },
      chat: [{ thread: 'crew', from: 'a', text: 'beach tomorrow. i am serious. who is the sober driver' }],
    },
  ],
});

export function fixtureContent() {
  return { venues: venues(), calendar: calendar(), reactions: reactions(), lines: lines(), packs: [housePartyPack(), pubNightPack(), dinerRunPack(), overlayPack(), ambientPack(), ripplePack()] };
}

// --- helpers --------------------------------------------------------------------------------------

// A director over the fixtures. `packs` are added; `edit(content, cast)` may change anything first.
export function makeDirector({ packs = [], edit = null, ...options } = {}) {
  const cast = fixtureCast();
  const content = fixtureContent();
  content.packs.push(...packs);
  edit?.(content, cast);
  return createDirector({ cast, content, ...options });
}

// A one-phase hosted night for a test's own beats.
export const testPack = (beats, extra = {}) => ({
  id: 'test_night', title: 'Test night', kind: 'party', venue: 'home', hosted: true,
  offer: { tags: [], blurbs: ['A test night.'] },
  cast: { base: 'residents', size: [6, 8] },
  phases: [{ id: 'main', label: 'Main', beats: [4, 4] }],
  beats,
  ...extra,
});

// The fixtures with one test pack and nothing else that could be drawn into it.
export function soloDirector(beats, extra = {}, options = {}) {
  return makeDirector({
    packs: [testPack(beats, extra)],
    ...options,
    edit: (content, cast) => {
      content.packs = content.packs.filter((pack) => pack.kind !== 'overlay');
      options.edit?.(content, cast);
    },
  });
}

// Runs `work(run)` as one engine call and returns { result, out }.
export function inRun(director, state, work) {
  const run = beginRun(director.engine, state);
  const result = work(run);
  return { result, out: finishRun(run) };
}

// Plays one beat by id, whatever its weight or phase. Returns its outputs, or null if it could not be cast.
export function play(director, state, beatId, prebound = null) {
  const { result, out } = inRun(director, state, (run) => playBeatById(run, beatId, prebound));
  return result ? out : null;
}

// Advances until the night is over, taking the first option of every choice. Returns every output.
export function playNight(director, state, pick = (choice) => choice.options[0].id) {
  const all = [];
  for (let guard = 0; guard < 2000 && state.scenario; guard++) {
    all.push(...(state.scenario.choice ? director.choose(state, pick(state.scenario.choice)) : director.advance(state)));
  }
  return all;
}

// Every piece of text a player could read in a list of outputs.
export function textsOf(outputs) {
  const found = [];
  const walk = (node) => {
    if (typeof node === 'string') found.push(node);
    else if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === 'object') Object.values(node).forEach(walk);
  };
  walk(outputs);
  return found;
}

export const ofType = (outputs, type) => outputs.filter((output) => output.type === type);

// The outputs of the night itself: everything before it ended (the morning after comes later).
export function nightOnly(outputs) {
  const end = outputs.findIndex((output) => output.type === 'scenario' && output.event === 'end');
  return end < 0 ? outputs : outputs.slice(0, end);
}
export const clone = (value) => JSON.parse(JSON.stringify(value));

// --- helpers for the phone, planner, react and mini-game tests ---------------------------------------

// A house party already running with these people there (the player is always added).
export function hostedNight(director, { playerId = 'remy', seed = 1, present = [...RESIDENTS, 'dex', 'milo', 'kit', 'biscuit'] } = {}) {
  const state = director.newGame({ playerId, seed });
  director.startScenario(state, 'house_party', { present });
  return state;
}

// A line as `from` would type it: the template rendered, in their text style. Reads only.
export function styled(director, state, from, template, ctx = {}) {
  return inRun(director, state, (run) => styleChat(run, renderText(run, template, ctx), from)).result;
}

// Every way `from` could say one of these variants.
export const styledAll = (director, state, from, variants, ctx = {}) => variants.map((template) => styled(director, state, from, template, ctx));

// A plan for the planner, with every field given.
export const partyPlan = (extra = {}) => ({
  scenarioId: 'house_party', date: '2025-08-29', invited: HUMANS.filter((id) => id !== 'remy'),
  openness: 'invite_only', extras: [], supplies: 'byob', neighborsWarned: false, ...extra,
});
