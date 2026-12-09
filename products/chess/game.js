'use strict';

function createGame() {
  const backRank = ['rook', 'knight', 'bishop', 'queen', 'king', 'bishop', 'knight', 'rook'];
  const rank = (color, types) => types.map(type => ({ color, type }));
  const pawns = Array(8).fill('pawn');
  const board = [
    ...rank('black', backRank),
    ...rank('black', pawns),
    ...Array(32).fill(null),
    ...rank('white', pawns),
    ...rank('white', backRank),
  ];
  let turn = 'white';
  let selected = null;
  let moveCount = 0;

  return {
    get board() { return board.slice(); },
    get turn() { return turn; },
    get selected() { return selected; },
    get moveCount() { return moveCount; },
    selectSquare(index) {
      if (!Number.isInteger(index) || index < 0 || index >= board.length) return;

      if (board[index]?.color === turn) {
        selected = selected === index ? null : index;
      } else if (selected !== null) {
        board[index] = board[selected];
        board[selected] = null;
        selected = null;
        turn = turn === 'white' ? 'black' : 'white';
        moveCount += 1;
      }
    },
  };
}

if (typeof module !== 'undefined') module.exports = { createGame };
