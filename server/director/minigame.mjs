// director.miniGame(state, event): the web mini-games (beer pong, the DJ booth) reporting back into the night.
import { DirectorError } from './errors.mjs';
import { MIDNIGHT } from './constants.mjs';
import { clamp100 } from './util.mjs';
import { emit } from './run.mjs';
import { addMemory, changePair } from './relations.mjs';
import { atHouse } from './people.mjs';
import { changeChar, changeWorld } from './effects.mjs';
import { react, reactionRule } from './react.mjs';

const LOUD_DB = 85;
const DJ_REACTIONS = { drop_hit: 'dj_drop_hit', trainwreck: 'dj_trainwreck', request_played: 'dj_request_played', request_ignored: 'dj_request_ignored' };

export function miniGame(run, event = {}) {
  const key = `${event?.game}:${event?.type}`;
  if (!Object.hasOwn(EVENTS, key)) throw new DirectorError('unknown_event', `no mini-game event "${key}"`);
  EVENTS[key](run, event);
}

const number = (value) => Number(value) || 0;

// Someone a mini-game names: a person in the cast who is not the player.
function person(run, id) {
  const { cast } = run.eng;
  if (id === undefined || id === null) return null;
  if (!cast.has(id)) throw new DirectorError('unknown_character', `no character "${id}"`);
  return cast.isHuman(id) && id !== run.state.playerId ? id : null;
}

const people = (run, ids) => [...new Set((Array.isArray(ids) ? ids : []).map((id) => person(run, id)).filter(Boolean))];

function names(run, ids) {
  const list = ids.map((id) => run.eng.cast.firstName(id));
  return list.length < 3 ? list.join(' and ') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
}

// The reaction rides along in the outputs. Content without a rule for it just has no reaction.
// `memory: false` when the game has already recorded the story itself.
function reactTo(run, type, event, options) {
  if (!reactionRule(run.eng, type)) return;
  emit(run, { type: 'reaction', reaction: react(run, { type, ...event }, options) });
}

// The offer is used up once the game has been played.
function closeMini(run, game) {
  const minis = run.state.scenario?.minis;
  const at = minis ? minis.findIndex((mini) => mini.game === game) : -1;
  if (at >= 0) minis.splice(at, 1);
}

const hostedNight = (run) => Boolean(run.state.scenario) && run.eng.index.scenarios[run.state.scenario.id].pack.hosted === true && atHouse(run);

// Beer pong: a name on campus for winning, a partner to trust, opponents who respect it or stay
// salty, a story, and the reaction (twice as strong after a redemption, a blowout or a streak).
function beerPongResult(run, event) {
  const { state } = run;
  const player = state.playerId;
  const partner = person(run, event.partnerId);
  const opponents = people(run, event.opponentIds).filter((id) => id !== partner);
  const won = event.won === true;
  const cups = number(event.cupsLeft);
  const highlights = event.highlights ?? {};
  const redemption = highlights.redemption === true;
  // A redemption, a blowout or a streak makes it a bigger deal.
  const big = [redemption, won && cups >= 4, number(highlights.streak) >= 3].filter(Boolean).length;
  if (won) changeWorld(run, 'campusRep', 1);
  if (partner) changePair(run, player, partner, { trust: won ? 3 : 1 });
  for (const id of opponents) {
    if (!won) changePair(run, player, id, { trust: 1 });
    else if (state.chars[id].traits.petty < 55) changePair(run, player, id, { trust: 2 });
    else {
      changePair(run, player, id, { tension: 2 + big });
      changeChar(run, id, { mood: 'salty' });
    }
  }
  addMemory(run, {
    text: beerPongStory(run, { won, partner, opponents, redemption, cups }),
    who: [player, partner, ...opponents].filter(Boolean),
    tags: ['beer_pong', won ? 'win' : 'loss'], weight: big ? 2 : 1,
  });
  closeMini(run, 'beer_pong');
  reactTo(run, won ? 'beer_pong_win' : 'beer_pong_loss', { targetId: opponents[0] ?? partner, intensity: big ? 2 : 1 }, { memory: false });
}

// Reads after "that", with the player as "you".
function beerPongStory(run, { won, partner, opponents, redemption, cups }) {
  const us = partner ? `you and ${names(run, [partner])}` : 'you';
  const them = names(run, opponents);
  if (!won) return them ? `${them} beat ${us} at beer pong` : `${us} lost at beer pong`;
  const how = redemption ? ' on a redemption shot' : cups >= 4 ? ` with ${cups} cups to spare` : '';
  return them ? `${us} beat ${them} at beer pong${how}` : `${us} won at beer pong${how}`;
}

// The room follows the decks: a third of the way toward the booth's energy each tick. Late and loud
// at the house is how the neighbours get involved.
function djTick(run, event) {
  const { state } = run;
  const sc = state.scenario;
  if (!sc) return;
  const { world } = state;
  world.partyEnergy = clamp100(world.partyEnergy + Math.round((clamp100(number(event.energy)) - world.partyEnergy) / 3));
  sc.energyPeak = Math.max(sc.energyPeak, world.partyEnergy);
  const over = number(event.noiseDb) - LOUD_DB;
  if (over > 0 && hostedNight(run) && state.clock.minutes >= MIDNIGHT) changeWorld(run, 'houseHeat', Math.min(5, Math.ceil(over / 5)));
}

function djMoment(run, event) {
  const { kind } = event;
  if (Object.hasOwn(DJ_REACTIONS, kind)) reactTo(run, DJ_REACTIONS[kind], { targetId: person(run, event.requesterId) });
  else if (kind === 'peak') {
    changeWorld(run, 'partyEnergy', 6);
    changeWorld(run, 'campusRep', 1);
  } else if (kind === 'floor_cleared') {
    changeWorld(run, 'partyEnergy', -8);
    changeWorld(run, 'campusRep', -1);
  } else throw new DirectorError('unknown_event', `no dj_booth moment of kind "${kind}"`);
}

// The set is over: a reputation for it either way, and a story.
function djSetEnd(run, event) {
  const average = clamp100(number(event.avgEnergy));
  const wrecks = Math.max(0, Math.round(number(event.trainwrecks)));
  const rep = (average >= 70 ? 2 : average >= 50 ? 1 : average < 30 ? -1 : 0) - (wrecks >= 3 ? 1 : 0);
  if (rep) changeWorld(run, 'campusRep', rep);
  const text = wrecks >= 3 ? 'you trainwrecked your way through a whole set'
    : average >= 70 ? 'you played a set that had the whole place moving'
      : average >= 50 ? 'you played a solid set on the decks'
        : average >= 30 ? 'you played a set nobody will remember' : 'you cleared the floor with a set';
  const tags = ['dj_booth', ...(rep > 0 ? ['win'] : rep < 0 ? ['loss', 'embarrassing'] : [])];
  addMemory(run, { text, who: [run.state.playerId], tags, weight: average >= 70 || rep < 0 ? 2 : 1 });
  closeMini(run, 'dj_booth');
}

const EVENTS = {
  'beer_pong:result': beerPongResult,
  'dj_booth:tick': djTick,
  'dj_booth:moment': djMoment,
  'dj_booth:set_end': djSetEnd,
};
