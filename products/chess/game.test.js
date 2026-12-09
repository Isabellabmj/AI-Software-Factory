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
  game.selectSquare(24);
  assert.equal(game.board[48], null);
  assert.deepEqual(game.board[24], { color: 'white', type: 'pawn' });
  assert.equal(game.selected, null);
  assert.equal(game.turn, 'black');
  assert.equal(game.moveCount, 1);
  game.selectSquare(24);
  assert.equal(game.selected, null);
  game.selectSquare(1);
  game.selectSquare(24);
  assert.equal(game.board[1], null);
  assert.deepEqual(game.board[24], { color: 'black', type: 'knight' });
  assert.equal(game.board.filter(Boolean).length, 31);
  assert.equal(game.selected, null);
  assert.equal(game.turn, 'white');
  assert.equal(game.moveCount, 2);
  assert.equal(createGame().moveCount, 0);
});

test('browser scripts render the board and update it when squares are clicked', () => {
  const squares = [];
  const turn = {};
  const moveCount = {};
  const board = { append: square => squares.push(square) };
  const document = {
    querySelector: selector => ({ '#board': board, '#turn': turn, '#move-count': moveCount })[selector],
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
  const context = createContext({ document });
  for (const script of ['game.js', 'ui.js']) {
    runInContext(readFileSync(join(__dirname, script), 'utf8'), context, { filename: script });
  }
  assert.equal(squares.length, 64);
  assert.match(readFileSync(join(__dirname, 'index.html'), 'utf8'), /id="move-count"/);
  assert.equal(moveCount.textContent, 'Antal træk: 0');
  assert.equal(squares.filter(square => square.textContent).length, 32);
  const darkSquares = squares.flatMap((square, index) => square.classList.has('dark') ? [index] : []);
  assert.equal(darkSquares.length, 32);
  assert.deepEqual(darkSquares.slice(0, 8), [1, 3, 5, 7, 8, 10, 12, 14]);
  assert.equal(squares[4].attributes['aria-label'], 'e8, sort konge');
  assert.equal(squares[60].attributes['aria-label'], 'e1, hvid konge');
  assert.equal(turn.textContent, 'Hvid i træk');
  squares[8].click();
  assert.equal(squares[8].attributes['aria-pressed'], 'false');
  squares[48].click();
  assert.equal(squares[48].attributes['aria-pressed'], 'true');
  assert.equal(moveCount.textContent, 'Antal træk: 0');
  squares[32].click();
  assert.equal(squares[48].attributes['aria-label'], 'a2, tomt felt');
  assert.equal(squares[32].attributes['aria-label'], 'a4, hvid bonde');
  assert.equal(moveCount.textContent, 'Antal træk: 1');
  assert.equal(turn.textContent, 'Sort i træk');
  squares[1].click();
  squares[32].click();
  assert.equal(moveCount.textContent, 'Antal træk: 2');
  assert.equal(turn.textContent, 'Hvid i træk');
});
