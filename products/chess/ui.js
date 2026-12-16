'use strict';

const game = createGame();
const boardElement = document.querySelector('#board');
const turnElement = document.querySelector('#turn');
const moveCountElement = document.querySelector('#move-count');
const errorElement = document.querySelector('#move-error');
const pieces = {
  king: ['♚', 'konge'],
  queen: ['♛', 'dronning'],
  rook: ['♜', 'tårn'],
  bishop: ['♝', 'løber'],
  knight: ['♞', 'springer'],
  pawn: ['♟', 'bonde'],
};
const colors = { white: 'Hvid', black: 'Sort' };

function choosePromotion() {
  if (typeof prompt !== 'function') return 'queen';
  const choice = prompt('Vælg forvandling (dronning, tårn, løber, springer):', 'dronning');
  const promotions = {
    dronning: 'queen',
    tårn: 'rook',
    løber: 'bishop',
    springer: 'knight',
  };
  return promotions[(choice ?? '').trim().toLowerCase()] ?? 'queen';
}

const squares = game.board.map((_, index) => {
  const square = document.createElement('button');
  square.type = 'button';
  square.className = 'square';
  if ((Math.floor(index / 8) + index % 8) % 2 !== 0) square.classList.add('dark');
  square.addEventListener('click', () => {
    let promotion = 'queen';
    if (game.selected !== null) {
      const selectedPiece = game.board[game.selected];
      const destinationRow = Math.floor(index / 8);
      if (selectedPiece?.type === 'pawn' && destinationRow === (selectedPiece.color === 'white' ? 0 : 7)) {
        promotion = choosePromotion();
      }
    }
    game.selectSquare(index, promotion);
    render();
  });
  boardElement.append(square);
  return square;
});

function render() {
  const turnText = colors[game.turn] + ' i træk';
  const status = {
    active: turnText,
    check: turnText + ' (skak)',
    checkmate: 'Skakmat. ' + colors[game.turn === 'white' ? 'black' : 'white'] + ' vinder.',
    stalemate: 'Pat. Spillet er remis.',
  }[game.status];
  if (turnElement.textContent !== status) turnElement.textContent = status;
  const error = game.error ?? '';
  if (errorElement.textContent !== error) errorElement.textContent = error;
  const moveCountText = 'Antal træk: ' + game.moveCount;
  if (moveCountElement.textContent !== moveCountText) moveCountElement.textContent = moveCountText;
  game.board.forEach((piece, index) => {
    const square = squares[index];
    const coordinate = 'abcdefgh'[index % 8] + (8 - Math.floor(index / 8));
    square.dataset.color = piece?.color ?? '';
    square.textContent = piece ? pieces[piece.type][0] : '';
    const description = piece ? colors[piece.color].toLowerCase() + ' ' + pieces[piece.type][1] : 'tomt felt';
    square.setAttribute('aria-label', coordinate + ', ' + description);
    square.setAttribute('aria-pressed', String(game.selected === index));
  });
}

render();
