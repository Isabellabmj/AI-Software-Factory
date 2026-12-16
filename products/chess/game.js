'use strict';

const opposite = color => color === 'white' ? 'black' : 'white';
const playerColors = ['white', 'black'];
const gameTypes = ['human', 'computer'];
const pieceTypes = ['king', 'queen', 'rook', 'bishop', 'knight', 'pawn'];
const defaultTimeLimitMs = 60 * 60 * 1000;
const castlingStarts = {
  white: { king: 60, kingSideRook: 63, queenSideRook: 56 },
  black: { king: 4, kingSideRook: 7, queenSideRook: 0 },
};
const promotionTypes = ['queen', 'rook', 'bishop', 'knight'];

function cloneCastlingRights(castlingRights) {
  return {
    white: {
      kingSide: castlingRights.white.kingSide,
      queenSide: castlingRights.white.queenSide,
    },
    black: {
      kingSide: castlingRights.black.kingSide,
      queenSide: castlingRights.black.queenSide,
    },
  };
}

function cloneBoard(position) {
  return Array.from(position, piece => piece ? { ...piece } : null);
}

function isSquare(square) {
  return Number.isInteger(square) && square >= 0 && square < 64;
}

function validateState(state) {
  if (!state || typeof state !== 'object') return false;
  if (!Array.isArray(state.board) || state.board.length !== 64) return false;
  if (!playerColors.includes(state.turn) || !Number.isInteger(state.moveCount) || state.moveCount < 0) return false;
  if (state.gameType !== undefined && !gameTypes.includes(state.gameType)) return false;

  if (state.remainingTimeMs !== undefined) {
    if (!state.remainingTimeMs || typeof state.remainingTimeMs !== 'object') return false;
    for (const color of playerColors) {
      const time = state.remainingTimeMs[color];
      if (!Number.isInteger(time) || time < 0) return false;
    }
  }

  const kings = { white: 0, black: 0 };
  for (const piece of state.board) {
    if (piece === null) continue;
    if (typeof piece !== 'object' || !playerColors.includes(piece.color) || !pieceTypes.includes(piece.type)) {
      return false;
    }
    if (piece.type === 'king') kings[piece.color] += 1;
  }
  if (kings.white !== 1 || kings.black !== 1) return false;

  const castlingRights = state.castlingRights;
  if (!castlingRights || typeof castlingRights !== 'object') return false;
  for (const color of playerColors) {
    if (!castlingRights[color] || typeof castlingRights[color] !== 'object') return false;
    if (typeof castlingRights[color].kingSide !== 'boolean' ||
        typeof castlingRights[color].queenSide !== 'boolean') {
      return false;
    }
  }

  const enPassantSquares = [state.enPassantSquare, state.enPassantPawnSquare];
  if (!(enPassantSquares.every(square => square === null) || enPassantSquares.every(isSquare))) return false;
  if (state.enPassantPawnSquare !== null) {
    const piece = state.board[state.enPassantPawnSquare];
    if (!piece || piece.type !== 'pawn' || piece.color === state.turn) return false;
  }
  return true;
}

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

function castleSide(from, to, color) {
  if (from !== castlingStarts[color].king || Math.abs(to - from) !== 2) return null;
  return to > from ? 'kingSide' : 'queenSide';
}

function initialCastlingRights(board) {
  const rights = {
    white: { kingSide: false, queenSide: false },
    black: { kingSide: false, queenSide: false },
  };
  for (const color of ['white', 'black']) {
    const starts = castlingStarts[color];
    const king = board[starts.king];
    if (!king || king.type !== 'king' || king.color !== color) continue;
    const kingSideRook = board[starts.kingSideRook];
    const queenSideRook = board[starts.queenSideRook];
    rights[color].kingSide = kingSideRook?.type === 'rook' && kingSideRook.color === color;
    rights[color].queenSide = queenSideRook?.type === 'rook' && queenSideRook.color === color;
  }
  return rights;
}

function disableCastlingByRookSquare(castlingRights, color, square) {
  const starts = castlingStarts[color];
  if (square === starts.kingSideRook) castlingRights[color].kingSide = false;
  if (square === starts.queenSideRook) castlingRights[color].queenSide = false;
}

function applyMove(board, move) {
  const nextBoard = board.slice();
  nextBoard[move.from] = null;
  if (move.special === 'enPassant') nextBoard[move.capturedPawnSquare] = null;
  if (move.special === 'castle') {
    nextBoard[move.rookTo] = nextBoard[move.rookFrom];
    nextBoard[move.rookFrom] = null;
  }
  const nextPiece = move.promotion ? { ...move.piece, type: move.promotion } : move.piece;
  nextBoard[move.to] = nextPiece;
  return nextBoard;
}

function moveDefinition(board, state, from, to, promotion = 'queen') {
  const piece = board[from];
  const target = board[to];
  if (!piece || target?.color === piece.color || target?.type === 'king') return null;

  if (piece.type === 'king') {
    const side = castleSide(from, to, piece.color);
    if (side) {
      const rights = state.castlingRights[piece.color];
      if (!rights[side]) return null;
      const starts = castlingStarts[piece.color];
      const rookFrom = side === 'kingSide' ? starts.kingSideRook : starts.queenSideRook;
      const rookTo = side === 'kingSide' ? to - 1 : to + 1;
      const rook = board[rookFrom];
      if (!rook || rook.type !== 'rook' || rook.color !== piece.color) return null;
      const step = side === 'kingSide' ? 1 : -1;
      for (let square = from + step; square !== rookFrom; square += step) {
        if (board[square]) return null;
      }
      if (inCheck(board, piece.color)) return null;
      const throughBoard = board.slice();
      throughBoard[from] = null;
      throughBoard[from + step] = piece;
      if (inCheck(throughBoard, piece.color)) return null;
      const finishBoard = board.slice();
      finishBoard[from] = null;
      finishBoard[to] = piece;
      if (inCheck(finishBoard, piece.color)) return null;
      return { from, to, piece, special: 'castle', rookFrom, rookTo };
    }
  }

  if (piece.type === 'pawn' && !target && Math.abs(to % 8 - from % 8) === 1) {
    const direction = piece.color === 'white' ? -8 : 8;
    if (to - from === direction + 1 || to - from === direction - 1) {
      if (to === state.enPassantSquare && board[state.enPassantPawnSquare]?.type === 'pawn' &&
          board[state.enPassantPawnSquare]?.color === opposite(piece.color)) {
        return {
          from,
          to,
          piece,
          special: 'enPassant',
          capturedPawnSquare: state.enPassantPawnSquare,
          promotion: null,
        };
      }
      return null;
    }
  }

  if (!followsMovement(board, from, to)) return null;

  const promotionRow = piece.color === 'white' ? 0 : 7;
  if (piece.type === 'pawn' && Math.floor(to / 8) === promotionRow) {
    if (!promotionTypes.includes(promotion)) return null;
    return { from, to, piece, special: 'normal', promotion };
  }

  return { from, to, piece, special: 'normal', promotion: null };
}

function inCheck(board, color) {
  const king = board.findIndex(piece => piece?.color === color && piece.type === 'king');
  return board.some((piece, from) =>
    piece?.color === opposite(color) && followsMovement(board, from, king, true));
}

function isLegalMove(board, state, from, to, promotion) {
  const move = moveDefinition(board, state, from, to, promotion);
  if (!move) return null;
  const nextBoard = applyMove(board, move);
  if (inCheck(nextBoard, move.piece.color)) return null;
  return move;
}

function positionStatus(board, state, turn) {
  const checked = inCheck(board, turn);
  const canMove = board.some((piece, from) =>
    piece?.color === turn && board.some((_, to) => isLegalMove(board, state, from, to)));
  if (canMove) return checked ? 'check' : 'active';
  return checked ? 'checkmate' : 'stalemate';
}

function finishedStatus(status) {
  return status === 'checkmate' || status === 'stalemate' || status === 'timeout';
}

function createGame({
  position,
  turn = 'white',
  gameType = 'human',
  initialTimeMs = defaultTimeLimitMs,
  random = () => Math.random(),
  now = () => Date.now(),
} = {}) {
  if (position && (position.length !== 64 || playerColors.some(color =>
    position.filter(piece => piece?.color === color && piece.type === 'king').length !== 1))) {
    throw new TypeError('En position skal have 64 felter og én konge af hver farve.');
  }
  if (!Number.isInteger(initialTimeMs) || initialTimeMs <= 0) {
    throw new TypeError('Starttiden skal være et positivt heltal i millisekunder.');
  }
  if (!gameTypes.includes(gameType)) throw new TypeError('Ugyldig spiltype.');
  if (typeof random !== 'function') throw new TypeError('random skal være en funktion.');
  if (typeof now !== 'function') throw new TypeError('now skal være en funktion.');
  const backRank = ['rook', 'knight', 'bishop', 'queen', 'king', 'bishop', 'knight', 'rook'];
  const rank = (color, types) => types.map(type => ({ color, type }));
  const pawns = Array(8).fill('pawn');
  const board = position ? cloneBoard(position) : [
    ...rank('black', backRank),
    ...rank('black', pawns),
    ...Array(32).fill(null),
    ...rank('white', pawns),
    ...rank('white', backRank),
  ];
  const state = {
    castlingRights: initialCastlingRights(board),
    enPassantSquare: null,
    enPassantPawnSquare: null,
  };
  let selected = null;
  let moveCount = 0;
  let status = positionStatus(board, state, turn);
  let error = null;
  let timeoutLoser = null;
  let timerLastUpdatedMs = now();
  let remainingTimeMs = {
    white: initialTimeMs,
    black: initialTimeMs,
  };

  function legalMovesForCurrentTurn() {
    const moves = [];
    for (let from = 0; from < board.length; from += 1) {
      const piece = board[from];
      if (!piece || piece.color !== turn) continue;
      for (let to = 0; to < board.length; to += 1) {
        if (piece.type === 'pawn' && Math.floor(to / 8) === (piece.color === 'white' ? 0 : 7)) {
          for (const promotion of promotionTypes) {
            const move = isLegalMove(board, state, from, to, promotion);
            if (move) moves.push(move);
          }
          continue;
        }
        const move = isLegalMove(board, state, from, to);
        if (move) moves.push(move);
      }
    }
    return moves;
  }

  function commitMove(move, nowMs) {
    const captured = move.special === 'enPassant' ? board[move.capturedPawnSquare] : board[move.to];
    const nextBoard = applyMove(board, move);
    for (let square = 0; square < board.length; square += 1) board[square] = nextBoard[square];

    state.enPassantSquare = null;
    state.enPassantPawnSquare = null;

    if (move.piece.type === 'king') {
      state.castlingRights[move.piece.color].kingSide = false;
      state.castlingRights[move.piece.color].queenSide = false;
    }
    if (move.piece.type === 'rook') {
      disableCastlingByRookSquare(state.castlingRights, move.piece.color, move.from);
    }
    if (captured?.type === 'rook') {
      disableCastlingByRookSquare(state.castlingRights, captured.color, move.special === 'enPassant' ? -1 : move.to);
    }
    if (move.piece.type === 'pawn' && Math.abs(move.to - move.from) === 16) {
      state.enPassantSquare = (move.from + move.to) / 2;
      state.enPassantPawnSquare = move.to;
    }

    selected = null;
    turn = opposite(turn);
    moveCount += 1;
    status = positionStatus(board, state, turn);
    timerLastUpdatedMs = nowMs;
  }

  function applyTimeoutIfNeeded() {
    if (remainingTimeMs.white > 0 && remainingTimeMs.black > 0) return false;
    timeoutLoser = remainingTimeMs[turn] === 0 ? turn : opposite(turn);
    status = 'timeout';
    selected = null;
    return true;
  }

  function applyElapsedTime(nowMs) {
    if (finishedStatus(status) || timerLastUpdatedMs === null) return;
    const elapsedMs = Math.max(0, Math.floor(nowMs - timerLastUpdatedMs));
    timerLastUpdatedMs = nowMs;
    if (elapsedMs === 0) return;
    remainingTimeMs[turn] = Math.max(0, remainingTimeMs[turn] - elapsedMs);
    applyTimeoutIfNeeded();
  }

  return {
    get board() { return board.map(piece => piece && { ...piece }); },
    get turn() { return turn; },
    get selected() { return selected; },
    get moveCount() { return moveCount; },
    get gameType() { return gameType; },
    get status() { return status; },
    get error() { return error; },
    get timeoutLoser() { return timeoutLoser; },
    get remainingTimeMs() {
      return {
        white: remainingTimeMs.white,
        black: remainingTimeMs.black,
      };
    },
    tick(nowMs = now()) {
      applyElapsedTime(nowMs);
      return {
        white: remainingTimeMs.white,
        black: remainingTimeMs.black,
      };
    },
    getState() {
      return {
        board: cloneBoard(board),
        moveCount,
        gameType,
        turn,
        remainingTimeMs: {
          white: remainingTimeMs.white,
          black: remainingTimeMs.black,
        },
        castlingRights: cloneCastlingRights(state.castlingRights),
        enPassantSquare: state.enPassantSquare,
        enPassantPawnSquare: state.enPassantPawnSquare,
      };
    },
    setState(nextState) {
      if (!validateState(nextState)) throw new TypeError('Ugyldig spiltilstand.');
      for (let square = 0; square < board.length; square += 1) {
        board[square] = nextState.board[square] ? { ...nextState.board[square] } : null;
      }
      moveCount = nextState.moveCount;
      turn = nextState.turn;
      gameType = nextState.gameType ?? 'human';
      state.castlingRights = cloneCastlingRights(nextState.castlingRights);
      state.enPassantSquare = nextState.enPassantSquare;
      state.enPassantPawnSquare = nextState.enPassantPawnSquare;
      if (nextState.remainingTimeMs) {
        remainingTimeMs = {
          white: nextState.remainingTimeMs.white,
          black: nextState.remainingTimeMs.black,
        };
      } else {
        remainingTimeMs = { white: initialTimeMs, black: initialTimeMs };
      }
      timerLastUpdatedMs = now();
      selected = null;
      timeoutLoser = null;
      status = positionStatus(board, state, turn);
      applyTimeoutIfNeeded();
      error = null;
    },
    getLegalMoves() {
      return legalMovesForCurrentTurn().map(move => ({ ...move, piece: { ...move.piece } }));
    },
    playRandomMove() {
      error = null;
      const nowMs = now();
      applyElapsedTime(nowMs);
      if (finishedStatus(status)) {
        error = 'Spillet er slut.';
        return null;
      }
      const legalMoves = legalMovesForCurrentTurn();
      if (legalMoves.length === 0) return null;
      const randomIndex = Math.floor(Math.max(0, random()) * legalMoves.length) % legalMoves.length;
      const move = legalMoves[randomIndex];
      commitMove(move, nowMs);
      return {
        from: move.from,
        to: move.to,
        promotion: move.promotion,
        special: move.special,
      };
    },
    selectSquare(index, promotion = 'queen') {
      error = null;
      const nowMs = now();
      applyElapsedTime(nowMs);
      if (finishedStatus(status)) {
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
        const move = isLegalMove(board, state, selected, index, promotion);
        if (!move) {
          error = 'Ulovligt træk.';
          return;
        }
        commitMove(move, nowMs);
      }
    },
  };
}

if (typeof module !== 'undefined') module.exports = { createGame };
