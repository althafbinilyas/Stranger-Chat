const COUNTRIES = [
  'Afghanistan', 'Albania', 'Algeria', 'Argentina', 'Australia', 'Austria',
  'Bangladesh', 'Belgium', 'Brazil', 'Bulgaria', 'Cambodia', 'Cameroon',
  'Canada', 'Chile', 'China', 'Colombia', 'Costa Rica', 'Croatia', 'Cuba',
  'Czech Republic', 'Denmark', 'Dominican Republic', 'Ecuador', 'Egypt',
  'Estonia', 'Ethiopia', 'Finland', 'France', 'Germany', 'Ghana', 'Greece',
  'Guatemala', 'Hungary', 'Iceland', 'India', 'Indonesia', 'Iran', 'Iraq',
  'Ireland', 'Israel', 'Italy', 'Jamaica', 'Japan', 'Jordan', 'Kazakhstan',
  'Kenya', 'Kuwait', 'Latvia', 'Lebanon', 'Lithuania', 'Malaysia', 'Mexico',
  'Morocco', 'Myanmar', 'Nepal', 'Netherlands', 'New Zealand', 'Nigeria',
  'Norway', 'Oman', 'Pakistan', 'Panama', 'Peru', 'Philippines', 'Poland',
  'Portugal', 'Qatar', 'Romania', 'Russia', 'Saudi Arabia', 'Senegal',
  'Serbia', 'Singapore', 'Slovakia', 'Slovenia', 'South Africa', 'South Korea',
  'Spain', 'Sri Lanka', 'Sweden', 'Switzerland', 'Taiwan', 'Tanzania',
  'Thailand', 'Tunisia', 'Turkey', 'Uganda', 'Ukraine', 'United Arab Emirates',
  'United Kingdom', 'United States', 'Uruguay', 'Venezuela', 'Vietnam',
  'Zambia', 'Zimbabwe',
];

const socket = io();

const landingView = document.getElementById('landing-view');
const waitingView = document.getElementById('waiting-view');
const chatView = document.getElementById('chat-view');

const startForm = document.getElementById('start-form');
const countrySelect = document.getElementById('country-select');
const ageAgreeCheckbox = document.getElementById('age-agree');
const startBtn = document.getElementById('start-btn');

const waitingHint = document.getElementById('waiting-hint');
const cancelWaitBtn = document.getElementById('cancel-wait-btn');

const statusDot = document.getElementById('status-dot');
const partnerCountryEl = document.getElementById('partner-country');
const reportBtn = document.getElementById('report-btn');
const blockBtn = document.getElementById('block-btn');
const nextBtn = document.getElementById('next-btn');
const messagesEl = document.getElementById('messages');

const strangerLeftBar = document.getElementById('stranger-left-bar');
const findNewBtn = document.getElementById('find-new-btn');
const changeCountryBtn = document.getElementById('change-country-btn');

const messageForm = document.getElementById('message-form');
const messageInput = document.getElementById('message-input');
const sendBtn = document.getElementById('send-btn');

let selectedCountry = '';
let isChatActive = false;

function populateCountries() {
  for (const country of COUNTRIES) {
    const option = document.createElement('option');
    option.value = country;
    option.textContent = country;
    countrySelect.appendChild(option);
  }
}

function showView(viewName) {
  landingView.classList.toggle('hidden', viewName !== 'landing');
  waitingView.classList.toggle('hidden', viewName !== 'waiting');
  chatView.classList.toggle('hidden', viewName !== 'chat');
}

function formatTime(timestamp) {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function scrollToBottom() {
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function appendSystemNotice(text, { isAlert = false } = {}) {
  const notice = document.createElement('div');
  notice.className = isAlert ? 'system-notice alert' : 'system-notice';
  notice.textContent = text;
  messagesEl.appendChild(notice);
  scrollToBottom();
}

function appendMessage(text, sender, timestamp = Date.now()) {
  const row = document.createElement('div');
  row.className = `message-row ${sender}`;

  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  bubble.textContent = text;

  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.textContent = `${sender === 'me' ? 'You' : 'Stranger'} · ${formatTime(timestamp)}`;

  row.appendChild(bubble);
  row.appendChild(meta);
  messagesEl.appendChild(row);
  scrollToBottom();
}

function setInputEnabled(enabled) {
  messageInput.disabled = !enabled;
  sendBtn.disabled = !enabled;
}

function startSearch() {
  if (!selectedCountry) return;
  waitingHint.textContent = `You selected ${selectedCountry}. Preferring someone from another country.`;
  showView('waiting');
  socket.emit('start-chat', { country: selectedCountry });
}

function updateStartButton() {
  startBtn.disabled = !(countrySelect.value && ageAgreeCheckbox.checked);
}

countrySelect.addEventListener('change', updateStartButton);
ageAgreeCheckbox.addEventListener('change', updateStartButton);

startForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!countrySelect.value || !ageAgreeCheckbox.checked) return;
  selectedCountry = countrySelect.value;
  startSearch();
});

cancelWaitBtn.addEventListener('click', () => {
  socket.emit('cancel-wait');
  showView('landing');
});

reportBtn.addEventListener('click', () => {
  reportBtn.disabled = true;
  socket.emit('report-user', null, (res) => {
    if (res && res.ok) {
      appendSystemNotice(res.message || "Thanks, we'll review this");
    } else {
      reportBtn.disabled = false;
    }
  });
});

blockBtn.addEventListener('click', () => {
  blockBtn.disabled = true;
  const wasActive = isChatActive;
  isChatActive = false;
  setInputEnabled(false);

  socket.emit('block-user', null, (res) => {
    if (!res || !res.ok) {
      blockBtn.disabled = false;
      return;
    }
    if (wasActive) {
      showView('waiting');
    } else {
      appendSystemNotice('Stranger blocked');
    }
  });
});

nextBtn.addEventListener('click', () => {
  isChatActive = false;
  setInputEnabled(false);
  showView('waiting');
  socket.emit('next');
});

findNewBtn.addEventListener('click', () => {
  showView('waiting');
  socket.emit('next');
});

changeCountryBtn.addEventListener('click', () => {
  socket.emit('cancel-wait');
  isChatActive = false;
  showView('landing');
});

messageForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!isChatActive) return;

  const text = messageInput.value.trim().slice(0, 500);
  if (!text) return;

  socket.emit('send-message', { text }, (res) => {
    if (res && res.ok) {
      messageInput.value = '';
      appendMessage(res.text, 'me', res.timestamp);
      messageInput.focus();
    } else if (res && res.error === 'rate-limit') {
      appendSystemNotice(res.message || 'Slow down', { isAlert: true });
    }
  });
});

socket.on('waiting', () => {
  isChatActive = false;
  showView('waiting');
});

socket.on('matched', ({ partnerCountry }) => {
  isChatActive = true;
  messagesEl.innerHTML = '';
  partnerCountryEl.textContent = partnerCountry;
  statusDot.classList.remove('disconnected');
  statusDot.classList.add('connected');
  strangerLeftBar.classList.add('hidden');
  reportBtn.disabled = false;
  blockBtn.disabled = false;
  setInputEnabled(true);
  showView('chat');
  appendSystemNotice(`Connected with a stranger from ${partnerCountry}`);
  messageInput.focus();
});

socket.on('message', ({ text, timestamp }) => {
  appendMessage(text, 'stranger', timestamp);
});

socket.on('stranger-left', () => {
  if (!isChatActive) return;
  isChatActive = false;
  statusDot.classList.remove('connected');
  statusDot.classList.add('disconnected');
  setInputEnabled(false);
  strangerLeftBar.classList.remove('hidden');
  appendSystemNotice('Stranger left', { isAlert: true });
});

socket.on('disconnect', () => {
  if (isChatActive) {
    isChatActive = false;
    statusDot.classList.remove('connected');
    statusDot.classList.add('disconnected');
    setInputEnabled(false);
    appendSystemNotice('Connection lost. Please refresh or try again.', { isAlert: true });
  }
});

populateCountries();
