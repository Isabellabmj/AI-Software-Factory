'use strict';

const opposite = color => color === 'white' ? 'black' : 'white';

function followsMovement(board, from, to, attackOnly = false) {
  if (from === to) return false;
  const piece = board[from];
  const row = Math.floor(from / 8);
  const rows = Math.floor(to / 8) - row;
  const columns = to % 8 - from % 8;
  const height = Math.abs(rows);
  const width = Math.abs(columns);

  if (piece.type === 'pawn') {
    const direction = piece.color === 'white' ? -1 : 1;
    if (attackOnly || board[to]) return rows === direction && width === 1;
    const startingRow = piece.color === 'white' ? 6 : 1;
    return width === 0 && (rows === direction ||
      (row === startingRow && rows === 2 * direction && !board[from + 8 * direction]));
  }
  if (piece.type === 'knight') return height * width === 2;
  if (piece.type === 'king') return height <= 1 && width <= 1;

  const straight = rows === 0 || columns === 0;
  const diagonal = height === width;
  if (!((straight && (piece.type === 'rook' || piece.type === 'queen')) ||
        (diagonal && (piece.type === 'bishop' || piece.type === 'queen')))) return false;

  const step = 8 * Math.sign(rows) + Math.sign(columns);
  for (let square = from + step; square !== to; square += step) {
    if (board[square]) return false;
  }
  return true;
}

function inCheck(board, color) {
  const king = board.findIndex(piece => piece?.color === color && piece.type === 'king');
  return board.some((piece, from) =>
    piece?.color === opposite(color) && followsMovement(board, from, king, true));
}

function isLegalMove(board, from, to) {
  const piece = board[from];
  const target = board[to];
  if (target?.color === piece.color || target?.type === 'king' ||
      !followsMovement(board, from, to)) return false;

  const nextBoard = board.slice();
  nextBoard[to] = piece;
  nextBoard[from] = null;
  return !inCheck(nextBoard, piece.color);
}

function positionStatus(board, turn) {
  const checked = inCheck(board, turn);
  const canMove = board.some((piece, from) =>
    piece?.color === turn && board.some((_, to) => isLegalMove(board, from, to)));
  if (canMove) return checked ? 'check' : 'active';
  return checked ? 'checkmate' : 'stalemate';
}

function createGame({ position, turn = 'white' } = {}) {
  if (position && (position.length !== 64 || ['white', 'black'].some(color =>
    position.filter(piece => piece?.color === color && piece.type === 'king').length !== 1))) {
    throw new TypeError('En position skal have 64 felter og én konge af hver farve.');
  }
  const backRank = ['rook', 'knight', 'bishop', 'queen', 'king', 'bishop', 'knight', 'rook'];
  const rank = (color, types) => types.map(type => ({ color, type }));
  const pawns = Array(8).fill('pawn');
  const board = position ? Array.from(position, piece => piece ? { ...piece } : null) : [
    ...rank('black', backRank),
    ...rank('black', pawns),
    ...Array(32).fill(null),
    ...rank('white', pawns),
    ...rank('white', backRank),
  ];
  let selected = null;
  let moveCount = 0;
  let status = positionStatus(board, turn);
  let error = null;

  return {
    get board() { return board.map(piece => piece && { ...piece }); },
    get turn() { return turn; },
    get selected() { return selected; },
    get moveCount() { return moveCount; },
    get status() { return status; },
    get error() { return error; },
    selectSquare(index) {
      error = null;
      if (status === 'checkmate' || status === 'stalemate') {
        error = 'Spillet er slut.';
        return;
      }
      if (!Number.isInteger(index) || index < 0 || index >= board.length) {
        error = 'Ugyldigt felt.';
        return;
      }

      if (board[index]?.color === turn) {
        selected = selected === index ? null : index;
      } else if (selected !== null) {
        if (!isLegalMove(board, selected, index)) {
          error = 'Ulovligt træk.';
          return;
        }
        board[index] = board[selected];
        board[selected] = null;
        selected = null;
        turn = opposite(turn);
        moveCount += 1;
        status = positionStatus(board, turn);
      }
    },
  };
}

if (typeof module !== 'undefined') module.exports = { createGame };
