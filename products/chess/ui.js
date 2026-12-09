'use strict';

const game = createGame();
const boardElement = document.querySelector('#board');
const turnElement = document.querySelector('#turn');
const moveCountElement = document.querySelector('#move-count');
const pieces = {
  king: ['♚', 'konge'],
  queen: ['♛', 'dronning'],
  rook: ['♜', 'tårn'],
  bishop: ['♝', 'løber'],
  knight: ['♞', 'springer'],
  pawn: ['♟', 'bonde'],
};
const colors = { white: 'Hvid', black: 'Sort' };

const squares = game.board.map((_, index) => {
  const square = document.createElement('button');
  square.type = 'button';
  square.className = 'square';
  if ((Math.floor(index / 8) + index % 8) % 2 !== 0) square.classList.add('dark');
  square.addEventListener('click', () => {
    game.selectSquare(index);
    render();
  });
  boardElement.append(square);
  return square;
});

function render() {
  const status = colors[game.turn] + ' i træk';
  if (turnElement.textContent !== status) turnElement.textContent = status;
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
