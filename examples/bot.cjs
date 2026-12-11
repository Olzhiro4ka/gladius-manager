const readline = require('node:readline');

const input = readline.createInterface({ input: process.stdin });
input.on('line', line => {
  const message = JSON.parse(line);
  if (message.type === 'hello') {
    console.log(JSON.stringify({ id: message.id, type: 'ready' }));
    return;
  }
  if (message.type === 'turn') {
    console.log(JSON.stringify({ id: message.id, action: choose(message) }));
  }
});

function choose({ self, state }) {
  const fighters = state.fighters || [state.fighter1, state.fighter2].filter(Boolean);
  const me = fighters.find(fighter => fighter.name === self);
  if (!me?.position || me.hitPoints <= 0) return 'Wait';
  // Замените эту строку своим решением на основе состояния матча.
  return state.turnNumber % 2 === 0 ? 'Move' : 'TurnRight';
}
