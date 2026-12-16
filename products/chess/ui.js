'use strict';

const boardElement = document.querySelector('#board');
const turnElement = document.querySelector('#turn');
const gameTypeElement = document.querySelector('#game-type');
const moveCountElement = document.querySelector('#move-count');
const whiteTimerElement = document.querySelector('#timer-white');
const blackTimerElement = document.querySelector('#timer-black');
const errorElement = document.querySelector('#move-error');
const saveButton = document.querySelector('#save-game');
const loadButton = document.querySelector('#load-game');
const newGameButton = document.querySelector('#new-game');
const opponentSelect = document.querySelector('#opponent-select');
const storageFeedbackElement = document.querySelector('#storage-feedback');
const gameStorageKey = 'chess-game-state';
const pieces = {
  king: ['♚', 'konge'],
  queen: ['♛', 'dronning'],
  rook: ['♜', 'tårn'],
  bishop: ['♝', 'løber'],
  knight: ['♞', 'springer'],
  pawn: ['♟', 'bonde'],
};
const colors = { white: 'Hvid', black: 'Sort' };
const gameTypeText = {
  human: 'To spillere',
  computer: 'Mod computer',
};
let game = createGame();
let storageFeedback = '';

function formatTime(milliseconds) {
  const totalSeconds = Math.ceil(Math.max(0, milliseconds) / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return String(minutes).padStart(2, '0') + ':' + String(seconds).padStart(2, '0');
}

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

function maybePlayComputerMove() {
  if (game.gameType !== 'computer' || game.turn !== 'black') return;
  if (game.status !== 'active' && game.status !== 'check') return;
  game.playRandomMove();
  render();
}

const squares = game.board.map((_, index) => {
  const square = document.createElement('button');
  square.type = 'button';
  square.className = 'square';
  if ((Math.floor(index / 8) + index % 8) % 2 !== 0) square.classList.add('dark');
  square.addEventListener('click', () => {
    if (game.gameType === 'computer' && game.turn === 'black') return;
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
    maybePlayComputerMove();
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
    timeout: 'Tiden er udløbet for ' + colors[game.timeoutLoser] + '. ' +
      colors[game.timeoutLoser === 'white' ? 'black' : 'white'] + ' vinder.',
  }[game.status];
  if (turnElement.textContent !== status) turnElement.textContent = status;
  const gameTypeLabel = 'Spiltype: ' + gameTypeText[game.gameType];
  if (gameTypeElement.textContent !== gameTypeLabel) gameTypeElement.textContent = gameTypeLabel;
  const error = game.error ?? '';
  if (errorElement.textContent !== error) errorElement.textContent = error;
  if (storageFeedbackElement.textContent !== storageFeedback) {
    storageFeedbackElement.textContent = storageFeedback;
  }
  const moveCountText = 'Antal træk: ' + game.moveCount;
  if (moveCountElement.textContent !== moveCountText) moveCountElement.textContent = moveCountText;
  const whiteTimeText = formatTime(game.remainingTimeMs.white);
  const blackTimeText = formatTime(game.remainingTimeMs.black);
  if (whiteTimerElement.textContent !== whiteTimeText) whiteTimerElement.textContent = whiteTimeText;
  if (blackTimerElement.textContent !== blackTimeText) blackTimerElement.textContent = blackTimeText;
  const whiteActive = game.status === 'active' || game.status === 'check' ? game.turn === 'white' : false;
  const blackActive = game.status === 'active' || game.status === 'check' ? game.turn === 'black' : false;
  whiteTimerElement.dataset.active = String(whiteActive);
  blackTimerElement.dataset.active = String(blackActive);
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

function syncOpponentSelectWithGameType() {
  if (opponentSelect.value !== game.gameType) opponentSelect.value = game.gameType;
}

function saveGame() {
  try {
    if (typeof localStorage === 'undefined') throw new TypeError('storage unavailable');
    localStorage.setItem(gameStorageKey, JSON.stringify(game.getState()));
    storageFeedback = 'Spillet er gemt';
  } catch {
    storageFeedback = 'Kunne ikke gemme spillet';
  }
  render();
}

function loadGame() {
  try {
    if (typeof localStorage === 'undefined') throw new TypeError('storage unavailable');
    const savedState = localStorage.getItem(gameStorageKey);
    if (savedState === null) {
      storageFeedback = 'Der findes ikke et gemt spil';
      render();
      return;
    }
    game.setState(JSON.parse(savedState));
    syncOpponentSelectWithGameType();
    storageFeedback = '';
    render();
    maybePlayComputerMove();
    return;
  } catch {
    storageFeedback = 'Kunne ikke indlæse spillet';
  }
  render();
}

function newGame() {
  const gameType = opponentSelect.value === 'computer' ? 'computer' : 'human';
  game = createGame({ gameType });
  syncOpponentSelectWithGameType();
  storageFeedback = '';
  render();
  maybePlayComputerMove();
}

saveButton.addEventListener('click', saveGame);
loadButton.addEventListener('click', loadGame);
newGameButton.addEventListener('click', newGame);

setInterval(() => {
  game.tick();
  render();
}, 250);

render();
maybePlayComputerMove();
