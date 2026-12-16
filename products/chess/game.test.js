'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInContext, createContext } = require('node:vm');
const { createGame } = require('./game');

test('all 64 squares have the correct starting positions', () => {
  const game = createGame();
  const codes = { rook: 'r', knight: 'n', bishop: 'b', queen: 'q', king: 'k', pawn: 'p' };
  const positions = game.board.map(piece => {
    if (!piece) return '.';
    const code = codes[piece.type];
    return piece.color === 'white' ? code.toUpperCase() : code;
  }).join('').match(/.{8}/g);
  assert.deepEqual(positions, [
    'rnbqkbnr', 'pppppppp', '........', '........',
    '........', '........', 'PPPPPPPP', 'RNBQKBNR',
  ]);
  assert.equal(game.turn, 'white');
  assert.equal(game.selected, null);
  assert.equal(game.moveCount, 0);
  assert.equal(game.gameType, 'human');
  assert.deepEqual(game.remainingTimeMs, { white: 3600000, black: 3600000 });
});

test('only the current player can select a piece, and selection can change or clear', () => {
  const game = createGame();
  game.selectSquare(8);
  game.selectSquare(24);
  assert.equal(game.selected, null);
  game.selectSquare(48);
  assert.equal(game.selected, 48);
  game.selectSquare(49);
  assert.equal(game.selected, 49);
  assert.deepEqual(game.board[48], { color: 'white', type: 'pawn' });
  game.selectSquare(49);
  assert.equal(game.selected, null);
  assert.equal(game.turn, 'white');
  game.selectSquare(-1);
  game.selectSquare(64);
  assert.equal(game.moveCount, 0);
});

test('moving to an empty square and capturing each pass the turn', () => {
  const game = createGame();
  game.selectSquare(48);
  game.selectSquare(32);
  assert.equal(game.board[48], null);
  assert.deepEqual(game.board[32], { color: 'white', type: 'pawn' });
  assert.equal(game.selected, null);
  assert.equal(game.turn, 'black');
  assert.equal(game.moveCount, 1);
  game.selectSquare(32);
  assert.equal(game.selected, null);
  game.selectSquare(1);
  game.selectSquare(18);
  game.selectSquare(32);
  game.selectSquare(24);
  game.selectSquare(18);
  game.selectSquare(24);
  assert.equal(game.board[18], null);
  assert.deepEqual(game.board[24], { color: 'black', type: 'knight' });
  assert.equal(game.board.filter(Boolean).length, 31);
  assert.equal(game.selected, null);
  assert.equal(game.turn, 'white');
  assert.equal(game.moveCount, 4);
  assert.equal(createGame().moveCount, 0);
});

const squareIndex = square => (8 - Number(square[1])) * 8 + 'abcdefgh'.indexOf(square[0]);

function gameAt(pieces, turn = 'white') {
  const position = Array(64).fill(null);
  for (const [square, color, type] of pieces) {
    position[squareIndex(square)] = { color, type };
  }
  return createGame({ position, turn });
}

function play(game, from, to, promotion) {
  game.selectSquare(squareIndex(from));
  game.selectSquare(squareIndex(to), promotion);
}

const kings = [['a1', 'white', 'king'], ['h8', 'black', 'king']];

for (const [type, from, legal, illegal] of [
  ['king', 'a1', ['a2', 'b2'], ['a3', 'h1']],
  ['queen', 'd4', ['d7', 'g7'], ['e6']],
  ['rook', 'd4', ['d7', 'g4'], ['g7']],
  ['bishop', 'd4', ['g7', 'b2'], ['d7']],
  ['knight', 'd4', ['e6', 'b3'], ['d6', 'e5']],
  ['pawn', 'd2', ['d3', 'd4'], ['c3', 'd1', 'd5']],
]) {
  test(type + ' accepts legal moves and rejects illegal moves without changing the position', () => {
    const pieces = type === 'king' ? kings : [...kings, [from, 'white', type]];
    for (const to of legal) {
      const game = gameAt(pieces);
      play(game, from, to);
      assert.equal(game.error, null);
      assert.deepEqual(game.board[squareIndex(to)], { color: 'white', type });
      assert.equal(game.moveCount, 1);
    }
    for (const to of illegal) {
      const game = gameAt(pieces);
      const before = game.board;
      play(game, from, to);
      assert.equal(game.error, 'Ulovligt træk.');
      assert.deepEqual(game.board, before);
      assert.equal(game.turn, 'white');
      assert.equal(game.moveCount, 0);
    }
  });
}

test('sliding pieces and pawns cannot cross occupied squares, while knights can jump', () => {
  for (const [type, from, blocker, to, legal] of [
    ['rook', 'd4', 'd5', 'd7', false],
    ['bishop', 'd4', 'e5', 'g7', false],
    ['queen', 'd4', 'e5', 'g7', false],
    ['pawn', 'd2', 'd3', 'd4', false],
    ['knight', 'd4', 'd5', 'e6', true],
  ]) {
    const game = gameAt([...kings, [from, 'white', type], [blocker, 'white', 'pawn']]);
    play(game, from, to);
    assert.equal(game.moveCount, Number(legal));
  }
});

test('black pawns capture diagonally and cannot capture straight ahead', () => {
  const game = gameAt([
    ...kings, ['d7', 'black', 'pawn'], ['d6', 'white', 'knight'], ['e6', 'white', 'rook'],
  ], 'black');
  play(game, 'd7', 'd6');
  assert.equal(game.error, 'Ulovligt træk.');
  game.selectSquare(squareIndex('e6'));
  assert.deepEqual(game.board[squareIndex('e6')], { color: 'black', type: 'pawn' });
});

test('moves that expose the king, enter pawn attacks or capture the king are rejected', () => {
  for (const [pieces, from, to] of [
    [[['e1', 'white', 'king'], ['e2', 'white', 'rook'],
      ['e8', 'black', 'rook'], ['h8', 'black', 'king']], 'e2', 'd2'],
    [[...kings, ['c3', 'black', 'pawn']], 'a1', 'b2'],
    [[['a1', 'white', 'king'], ['h1', 'white', 'rook'], ['h8', 'black', 'king']], 'h1', 'h8'],
    [[['a1', 'white', 'king'], ['c1', 'black', 'king']], 'a1', 'b1'],
  ]) {
    const game = gameAt(pieces);
    play(game, from, to);
    assert.equal(game.error, 'Ulovligt træk.');
    assert.equal(game.moveCount, 0);
  }
});

test('check is reported and the player must resolve it', () => {
  const game = gameAt([...kings, ['g1', 'white', 'rook'], ['b7', 'black', 'pawn']]);
  play(game, 'g1', 'h1');
  assert.equal(game.status, 'check');
  play(game, 'b7', 'b6');
  assert.equal(game.error, 'Ulovligt træk.');
  play(game, 'h8', 'g8');
  assert.equal(game.status, 'active');
  assert.equal(game.moveCount, 2);
});

test('checkmate and stalemate are reported and end the game', () => {
  for (const [destination, status] of [['b7', 'checkmate'], ['c7', 'stalemate']]) {
    const game = gameAt([['c6', 'white', 'king'], ['b6', 'white', 'queen'], ['a8', 'black', 'king']]);
    play(game, 'b6', destination);
    assert.equal(game.status, status);
    const before = game.board;
    play(game, 'a8', 'a7');
    assert.equal(game.error, 'Spillet er slut.');
    assert.deepEqual(game.board, before);
    assert.equal(game.moveCount, 1);
  }
});

test('castling moves king and rook for both sides when legal', () => {
  const whiteCastle = gameAt([
    ['e1', 'white', 'king'], ['h1', 'white', 'rook'], ['a8', 'black', 'king'],
  ]);
  play(whiteCastle, 'e1', 'g1');
  assert.equal(whiteCastle.error, null);
  assert.deepEqual(whiteCastle.board[squareIndex('g1')], { color: 'white', type: 'king' });
  assert.deepEqual(whiteCastle.board[squareIndex('f1')], { color: 'white', type: 'rook' });

  const blackCastle = gameAt([
    ['e1', 'white', 'king'], ['e8', 'black', 'king'], ['a8', 'black', 'rook'],
  ], 'black');
  play(blackCastle, 'e8', 'c8');
  assert.equal(blackCastle.error, null);
  assert.deepEqual(blackCastle.board[squareIndex('c8')], { color: 'black', type: 'king' });
  assert.deepEqual(blackCastle.board[squareIndex('d8')], { color: 'black', type: 'rook' });
});

test('castling is blocked by checks, attacked transit squares and moved king', () => {
  const checked = gameAt([
    ['e1', 'white', 'king'], ['h1', 'white', 'rook'], ['e8', 'black', 'rook'], ['a8', 'black', 'king'],
  ]);
  play(checked, 'e1', 'g1');
  assert.equal(checked.error, 'Ulovligt træk.');

  const attackedPath = gameAt([
    ['e1', 'white', 'king'], ['h1', 'white', 'rook'], ['f8', 'black', 'rook'], ['a8', 'black', 'king'],
  ]);
  play(attackedPath, 'e1', 'g1');
  assert.equal(attackedPath.error, 'Ulovligt træk.');

  const movedKing = gameAt([
    ['e1', 'white', 'king'], ['h1', 'white', 'rook'], ['a8', 'black', 'king'],
  ]);
  play(movedKing, 'e1', 'f1');
  play(movedKing, 'a8', 'a7');
  play(movedKing, 'f1', 'e1');
  play(movedKing, 'a7', 'a8');
  play(movedKing, 'e1', 'g1');
  assert.equal(movedKing.error, 'Ulovligt træk.');
});

test('en passant is legal immediately after a two-square pawn move', () => {
  const game = gameAt([
    ['e1', 'white', 'king'], ['a8', 'black', 'king'], ['e5', 'white', 'pawn'], ['d7', 'black', 'pawn'],
  ], 'black');
  play(game, 'd7', 'd5');
  assert.equal(game.error, null);
  play(game, 'e5', 'd6');
  assert.equal(game.error, null);
  assert.deepEqual(game.board[squareIndex('d6')], { color: 'white', type: 'pawn' });
  assert.equal(game.board[squareIndex('d5')], null);
});

test('en passant is not legal after waiting one move', () => {
  const game = gameAt([
    ['e1', 'white', 'king'], ['a8', 'black', 'king'],
    ['e5', 'white', 'pawn'], ['d7', 'black', 'pawn'], ['h2', 'white', 'rook'], ['h7', 'black', 'rook'],
  ], 'black');
  play(game, 'd7', 'd5');
  play(game, 'h2', 'h3');
  play(game, 'h7', 'h6');
  play(game, 'e5', 'd6');
  assert.equal(game.error, 'Ulovligt træk.');
  assert.deepEqual(game.board[squareIndex('d5')], { color: 'black', type: 'pawn' });
  assert.deepEqual(game.board[squareIndex('e5')], { color: 'white', type: 'pawn' });
});

test('pawn promotion supports all non-king choices and rejects invalid promotion', () => {
  for (const promoted of ['queen', 'rook', 'bishop', 'knight']) {
    const game = gameAt([
      ['e1', 'white', 'king'], ['h8', 'black', 'king'], ['a7', 'white', 'pawn'],
    ]);
    play(game, 'a7', 'a8', promoted);
    assert.equal(game.error, null);
    assert.deepEqual(game.board[squareIndex('a8')], { color: 'white', type: promoted });
  }

  const invalid = gameAt([
    ['e1', 'white', 'king'], ['h8', 'black', 'king'], ['a7', 'white', 'pawn'],
  ]);
  play(invalid, 'a7', 'a8', 'king');
  assert.equal(invalid.error, 'Ulovligt træk.');
  assert.deepEqual(invalid.board[squareIndex('a7')], { color: 'white', type: 'pawn' });
});


test('computer can play a random legal move on its turn', () => {
  const game = createGame({ gameType: 'computer', random: () => 0 });
  play(game, 'e2', 'e4');

  const legalMoves = game.getLegalMoves();
  assert.ok(legalMoves.length > 0);
  const expected = legalMoves[0];
  const chosen = game.playRandomMove();

  assert.equal(chosen.from, expected.from);
  assert.equal(chosen.to, expected.to);
  assert.equal(game.moveCount, 2);
  assert.equal(game.turn, 'white');
  assert.equal(game.error, null);
});

test('saved game state can be restored exactly, including move count and board', () => {
  const game = createGame({ gameType: 'computer' });
  play(game, 'e2', 'e4');
  play(game, 'a7', 'a6');
  play(game, 'g1', 'f3');
  const savedState = game.getState();

  const restored = createGame();
  restored.setState(savedState);

  assert.equal(restored.error, null);
  assert.equal(restored.gameType, 'computer');
  assert.equal(restored.moveCount, savedState.moveCount);
  assert.equal(restored.turn, savedState.turn);
  assert.deepEqual(restored.board, savedState.board);
  assert.deepEqual(restored.getState(), savedState);
});

test('timer starts at 60 minutes and counts down only for the player in turn', () => {
  let now = 1000;
  const game = createGame({ now: () => now });
  assert.deepEqual(game.remainingTimeMs, { white: 3600000, black: 3600000 });

  now += 5000;
  game.tick();
  assert.deepEqual(game.remainingTimeMs, { white: 3595000, black: 3600000 });

  play(game, 'e2', 'e4');
  assert.equal(game.turn, 'black');

  now += 2000;
  game.tick();
  assert.deepEqual(game.remainingTimeMs, { white: 3595000, black: 3598000 });
});

test('game ends automatically when a timer reaches zero', () => {
  let now = 0;
  const game = createGame({ now: () => now, initialTimeMs: 3000 });
  now += 3000;
  game.tick();

  assert.equal(game.status, 'timeout');
  assert.equal(game.timeoutLoser, 'white');

  play(game, 'e2', 'e4');
  assert.equal(game.error, 'Spillet er slut.');
  assert.equal(game.moveCount, 0);
});

test('loaded timers continue from saved values without counting closed time', () => {
  let now = 0;
  const game = createGame({ now: () => now });
  now += 7000;
  game.tick();
  play(game, 'e2', 'e4');
  const savedState = game.getState();

  let restoredNow = 999999;
  const restored = createGame({ now: () => restoredNow });
  restored.setState(savedState);
  assert.deepEqual(restored.remainingTimeMs, savedState.remainingTimeMs);

  restoredNow += 1500;
  restored.tick();
  assert.deepEqual(restored.remainingTimeMs, {
    white: savedState.remainingTimeMs.white,
    black: savedState.remainingTimeMs.black - 1500,
  });
});

test('browser scripts render the board and update it when squares are clicked', () => {
  const squares = [];
  const turn = {};
  const gameType = {};
  const moveCount = {};
  const whiteTimer = { dataset: {} };
  const blackTimer = { dataset: {} };
  const error = {};
  const storageFeedback = {};
  const saveButton = {};
  const loadButton = {};
  const newGameButton = {};
  const opponentSelect = { value: 'human' };
  const board = { append: square => squares.push(square) };
  const storage = {};
  const localStorage = {
    setItem(key, value) { storage[key] = String(value); },
    getItem(key) { return Object.prototype.hasOwnProperty.call(storage, key) ? storage[key] : null; },
  };
  const clock = { now: 0 };
  const Date = { now: () => clock.now };
  let timerCallback = null;
  const setInterval = callback => {
    timerCallback = callback;
    return 1;
  };
  const document = {
    querySelector: selector => ({
      '#board': board,
      '#turn': turn,
      '#game-type': gameType,
      '#move-count': moveCount,
      '#timer-white': whiteTimer,
      '#timer-black': blackTimer,
      '#move-error': error,
      '#storage-feedback': storageFeedback,
      '#save-game': saveButton,
      '#load-game': loadButton,
      '#new-game': newGameButton,
      '#opponent-select': opponentSelect,
    })[selector],
    createElement(tag) {
      assert.equal(tag, 'button');
      const attributes = {};
      return {
        attributes,
        dataset: {},
        classList: new Set(),
        setAttribute: (name, value) => { attributes[name] = value; },
        addEventListener(event, listener) {
          assert.equal(event, 'click');
          this.click = listener;
        },
      };
    },
  };
  for (const button of [saveButton, loadButton, newGameButton]) {
    button.addEventListener = (event, listener) => {
      assert.equal(event, 'click');
      button.click = listener;
    };
  }

  const context = createContext({ document, localStorage, Date, setInterval });
  for (const script of ['game.js', 'ui.js']) {
    runInContext(readFileSync(join(__dirname, script), 'utf8'), context, { filename: script });
  }
  assert.equal(typeof timerCallback, 'function');
  assert.equal(squares.length, 64);
  assert.match(readFileSync(join(__dirname, 'index.html'), 'utf8'), /id="move-count"/);
  assert.match(readFileSync(join(__dirname, 'index.html'), 'utf8'), /id="game-type"/);
  assert.match(readFileSync(join(__dirname, 'index.html'), 'utf8'), /id="opponent-select"/);
  assert.match(readFileSync(join(__dirname, 'index.html'), 'utf8'), />Nyt spil</);
  assert.match(readFileSync(join(__dirname, 'index.html'), 'utf8'), />Gem spil</);
  assert.match(readFileSync(join(__dirname, 'index.html'), 'utf8'), />Indlæs spil</);
  assert.equal(moveCount.textContent, 'Antal træk: 0');
  assert.equal(gameType.textContent, 'Spiltype: To spillere');
  assert.equal(opponentSelect.value, 'human');
  assert.equal(whiteTimer.textContent, '60:00');
  assert.equal(blackTimer.textContent, '60:00');
  assert.equal(squares.filter(square => square.textContent).length, 32);
  const darkSquares = squares.flatMap((square, index) => square.classList.has('dark') ? [index] : []);
  assert.equal(darkSquares.length, 32);
  assert.deepEqual(darkSquares.slice(0, 8), [1, 3, 5, 7, 8, 10, 12, 14]);
  assert.equal(squares[4].attributes['aria-label'], 'e8, sort konge');
  assert.equal(squares[60].attributes['aria-label'], 'e1, hvid konge');
  assert.equal(turn.textContent, 'Hvid i træk');
  clock.now = 1000;
  timerCallback();
  assert.equal(whiteTimer.textContent, '59:59');
  assert.equal(blackTimer.textContent, '60:00');
  squares[8].click();
  assert.equal(squares[8].attributes['aria-pressed'], 'false');
  squares[48].click();
  assert.equal(squares[48].attributes['aria-pressed'], 'true');
  assert.equal(moveCount.textContent, 'Antal træk: 0');
  squares[24].click();
  assert.equal(error.textContent, 'Ulovligt træk.');
  assert.equal(squares[48].attributes['aria-pressed'], 'true');
  squares[32].click();
  assert.equal(error.textContent, '');
  assert.equal(squares[48].attributes['aria-label'], 'a2, tomt felt');
  assert.equal(squares[32].attributes['aria-label'], 'a4, hvid bonde');
  assert.equal(moveCount.textContent, 'Antal træk: 1');
  assert.equal(turn.textContent, 'Sort i træk');
  saveButton.click();
  assert.equal(storageFeedback.textContent, 'Spillet er gemt');
  assert.equal(typeof storage['chess-game-state'], 'string');

  squares[9].click();
  squares[17].click();
  assert.equal(moveCount.textContent, 'Antal træk: 2');

  loadButton.click();
  assert.equal(storageFeedback.textContent, '');
  assert.equal(moveCount.textContent, 'Antal træk: 1');
  assert.equal(turn.textContent, 'Sort i træk');

  delete storage['chess-game-state'];
  loadButton.click();
  assert.equal(storageFeedback.textContent, 'Der findes ikke et gemt spil');
  assert.equal(moveCount.textContent, 'Antal træk: 1');

  squares[1].click();
  squares[18].click();
  assert.equal(moveCount.textContent, 'Antal træk: 2');
  assert.equal(turn.textContent, 'Hvid i træk');

  opponentSelect.value = 'computer';
  clock.now = 1500;
  timerCallback();
  assert.equal(opponentSelect.value, 'computer');
  newGameButton.click();
  assert.equal(gameType.textContent, 'Spiltype: Mod computer');
  assert.equal(opponentSelect.value, 'computer');
  assert.equal(moveCount.textContent, 'Antal træk: 0');
  assert.equal(turn.textContent, 'Hvid i træk');

  squares[52].click();
  squares[36].click();
  assert.equal(moveCount.textContent, 'Antal træk: 2');
  assert.equal(turn.textContent, 'Hvid i træk');

  saveButton.click();
  opponentSelect.value = 'human';
  newGameButton.click();
  assert.equal(gameType.textContent, 'Spiltype: To spillere');
  loadButton.click();
  assert.equal(gameType.textContent, 'Spiltype: Mod computer');
  assert.equal(opponentSelect.value, 'computer');
});

