// Every vocabulary in DIRECTOR.md, in one place. The validator and the engine both read these.
export const TRAITS = ['reckless', 'loyalty', 'social', 'petty', 'romantic', 'chill', 'chatty'];
export const TEXT_STYLES = ['lower', 'proper', 'caps', 'emoji', 'dry', 'stretch'];
export const MOODS = ['chill', 'happy', 'hyped', 'flirty', 'proud', 'amused', 'anxious', 'annoyed', 'salty', 'sad', 'wasted', 'tired'];
export const STATUSES = ['none', 'crush', 'talking', 'dating', 'exes', 'beef'];
export const SETTABLE_STATUSES = ['talking', 'dating', 'exes', 'none'];
export const TONES = ['loyal', 'honest', 'chill', 'chaotic', 'petty', 'flirty', 'responsible', 'deflect', 'hype', 'kind'];
export const WORLD_STATS = ['houseHeat', 'partyEnergy', 'campusRep', 'mess', 'drama'];

// The tags writers may rely on. A tag outside this list is fine only when someone in the cast has it.
export const TAGS = [
  'stoner', 'gamer', 'film_buff', 'music_head', 'hip_hop', 'raver', 'concert_goer', 'sports_fan', 'adventurer', 'traveler',
  'outdoorsy', 'climber', 'cyclist', 'hippie', 'free_spirit', 'flirt', 'shy', 'laid_back', 'high_energy', 'immature', 'quiet',
  'shot_maker', 'always_out', 'down_for_anything', 'easygoing',
];

export const RIPPLE = {
  houseWarning: 'Event.KelseyHouseWarning',
  crowdSurge: 'Event.CrowdSurge',
  crossGroupClash: 'Event.CrossGroupClash',
  roadTrip: 'Event.SpontaneousRoadTrip',
  petChaos: 'Event.GrizzlyChaos',
};
export const RIPPLE_TAGS = Object.values(RIPPLE);

export const VENUE_KINDS = ['house', 'bar', 'club', 'street', 'stadium', 'campus', 'festival', 'beach', 'springs', 'road', 'rental'];
export const SCENARIO_KINDS = ['party', 'bar', 'club', 'tailgate', 'holiday', 'festival', 'road_trip', 'spring_break', 'hangout'];
export const PACK_KINDS = [...SCENARIO_KINDS, 'overlay', 'ambient', 'ripple'];
export const DRINKING_KINDS = ['party', 'bar', 'club', 'tailgate', 'holiday', 'festival', 'spring_break'];
export const CAST_BASES = ['residents', 'main_crew', 'everyone', 'small'];
export const DEFAULT_SIZE = { residents: [8, 16], main_crew: [8, 16], everyone: [12, 30], small: [4, 7] };

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const SLOT_NAMES = ['morning', 'afternoon', 'evening', 'night'];
export const SLOT_MINUTES = { morning: 600, afternoon: 840, evening: 1080, night: 1260 };
export const MIDNIGHT = 1440;
export const ONE_AM = 1500;

export const EFFECT_OPS = ['pair', 'status', 'char', 'world', 'memory', 'rumor', 'flag', 'ripple', 'leave', 'arrive', 'moment', 'mini', 'queue', 'offer', 'prop', 'end'];
export const SCENARIO_ONLY_OPS = ['flag', 'leave', 'arrive', 'mini', 'queue', 'prop', 'end'];
export const OFFER_DAYS = 2;
// `{a.full}` and `{pet.kind}` are not props.
export const RESERVED_PROP_KEYS = ['full', 'kind'];
// Ground rule 5: nobody drives impaired. The prop `ride` marks tonight's sober driver, and `drunk` at
// or below SOBER_MAX is sober: less than one drink (the smallest drink a choice gives the player is 8).
export const RIDE_PROP = 'ride';
export const SOBER_MAX = 7;
// Anyone whose `drunk` lands here or higher is `wasted`, the player included.
export const WASTED_AT = 85;
// A beat with this tag is about someone getting too close to somebody's partner: one of its roles must
// be a `rival` (ground rule 4 decides who can be one).
export const RIVAL_TAG = 'jealousy';
export const MOMENT_RISKS = ['hype', 'wholesome', 'embarrassing'];
export const MINI_GAMES = ['beer_pong', 'dj_booth'];
export const FEED_KINDS = ['story', 'post'];
export const STANDING_THREADS = ['house', 'crew'];
export const WHO_VALUES = ['present', 'player', 'absent', 'anyone', 'resident', 'host', 'owner', 'bridge', 'pet', 'namesake'];
export const WHERE_KEYS = ['tag', 'tagsAny', 'notTag', 'trait', 'drunk', 'energy', 'mood', 'resident', 'group', 'single', 'protected', 'not', 'present', 'wasThere', 'hasProp', 'noProp'];
export const REL_RANGES = ['trust', 'tension', 'attraction', 'attractionBack'];
export const REL_FLAGS = ['sameGroup', 'family', 'bond', 'canRomance', 'rival', 'namesakeOf'];
export const PICK_PAIR_STATS = ['trust', 'tension', 'attraction'];
export const WHEN_KEYS = ['world', 'flags', 'notFlags', 'minPresent', 'maxPresent', 'playerIs', 'playerNot', 'clock', 'slot', 'dayTags', 'after', 'chance'];
export const PLAYER_KEYS = ['owner', 'host', 'bridge', 'resident', 'single', 'talking', 'dating', 'seeing', 'protected'];
// An offer is judged before the night exists: nothing about the room or tonight's clock can be asked.
export const OFFER_WHEN_KEYS = ['world', 'playerIs', 'playerNot', 'slot', 'dayTags', 'after', 'chance'];

// People the engine can name without a role, as text slots and as references in effects.
export const PEOPLE_SLOTS = ['player', 'host', 'owner', 'bridge', 'pet'];
export const RESERVED_SLOTS = [...PEOPLE_SLOTS, 'venue', 'spot', 'memory'];
// Ground rule 2. Whole words, any letter case. The last six are how the same words get typed.
export const GENDERED_WORDS = [
  'he', 'she', 'him', 'her', 'his', 'hers', 'himself', 'herself', 'boyfriend', 'girlfriend',
  'boyfriends', 'girlfriends', 'bf', 'gf', 'hes', 'shes', 'wingman', 'wingwoman',
];
// First names that are also ordinary words. The validator's literal-name check cannot tell "no chance"
// from the person, so for these it only objects to the capitalised word in the middle of a sentence.
export const ORDINARY_WORD_NAMES = [
  'angel', 'april', 'art', 'bear', 'bill', 'brook', 'buddy', 'carter', 'chance', 'chase', 'cliff', 'dale', 'dawn', 'dean', 'drew',
  'faith', 'frank', 'grace', 'grant', 'guy', 'heath', 'hope', 'hunter', 'ivy', 'jack', 'joy', 'june', 'lane', 'lucky', 'mark', 'mason',
  'max', 'may', 'miles', 'pat', 'ray', 'reed', 'rich', 'river', 'rob', 'rose', 'sage', 'sky', 'star', 'summer', 'sunny', 'wade', 'will',
];
export const GOSSIP_REPLIES = { keep_quiet: 'loyal', pass_it_on: 'petty', tell_them: 'honest' };
export const REACTION_TARGETS = ['explicit', 'host', 'owner', 'pet', 'nearest'];
// What a reaction rule may ask for before it answers as written (its `needs`).
export const REACTION_NEEDS = ['romance', 'actor'];
export const DISPOSITIONS = ['warm', 'neutral', 'cold'];
export const REACTION_DELTAS = { trust: 10, loyalty: 10, drama: 10, houseHeat: 15, partyEnergy: 15, campusRep: 5, mess: 20 };

// Every `type` an output can have (DIRECTOR.md "Outputs").
export const OUTPUT_TYPES = [
  'scenario', 'phase', 'narration', 'chat', 'feed', 'feed_update', 'choice', 'moment', 'mini', 'status', 'rumor', 'ripple', 'rsvp',
  'reaction', 'world', 'toast',
];

// The party planner's plan.
export const PARTY_OPENNESS = ['invite_only', 'plus_ones', 'posted'];
export const PARTY_EXTRAS = ['beer_pong', 'dj', 'pool', 'firepit', 'movie_room'];
export const PARTY_SUPPLIES = ['byob', 'chip_in', 'host_covers'];
export const RSVP_ANSWERS = ['yes', 'maybe', 'no'];
// Why someone said yes or no: the keys of lines.rsvp.yesBecause and lines.rsvp.noBecause.
export const RSVP_REASONS = { yes: ['partner', 'family', 'friend', 'special'], no: ['beef', 'exes', 'busy', 'otherGroup'] };
export const OWNER_MOODS = ['fine', 'wary', 'no'];
export const CONFLICT_KINDS = ['beef', 'exes', 'namesakes', 'cross_group'];

export const LIMITS = { pair: 15, char: 30, world: 20, trait: 5, log: 300, memories: 400, rumors: 60, messages: 200, feed: 200, moments: 40, eventThreads: 6, planThreads: 3 };
export const RUMOR_LIFE_DAYS = 10;
// Fewer ambient beats than this that could be played, and the slot draws one beat instead of up to three.
export const AMBIENT_LOW_WATER = 6;
export const START_WORLD = { houseHeat: 10, partyEnergy: 0, campusRep: 40, mess: 15, drama: 10 };
