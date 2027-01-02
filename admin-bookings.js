import {
    db, collection, query, orderBy, onSnapshot,
    doc, updateDoc, addDoc, getDoc, deleteDoc, serverTimestamp, setDoc
} from './firebase.js';

const PET_ICON_DOG   = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11.25 16.25h1.5L12 17z"/><path d="M16 14v.5"/><path d="M4.42 11.247A13.152 13.152 0 0 0 4 14.556C4 18.728 7.582 21 12 21s8-2.272 8-6.444a11.702 11.702 0 0 0-.493-3.309"/><path d="M8 14v.5"/><path d="M8.5 8.5c-.384 1.05-1.083 2.028-2.344 2.5-1.931.722-3.576-.297-3.656-1-.113-.994 1.177-6.53 4-7 1.923-.321 3.651.845 3.651 2.235A7.497 7.497 0 0 1 14 5.277c0-1.39 1.844-2.598 3.767-2.277 2.823.47 4.113 6.006 4 7-.08.703-1.725 1.722-3.656 1-1.261-.472-1.855-1.45-2.239-2.5"/></svg>`;
const PET_ICON_CAT   = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5c.67 0 1.35.09 2 .26 1.78-2 5.03-2.84 6.42-2.26 1.4.58-.42 7-.42 7 .57 1.07 1 2.24 1 3.44C21 17.9 16.97 21 12 21s-9-3-9-7.56c0-1.25.5-2.4 1-3.44 0 0-1.89-6.42-.5-7 1.39-.58 4.72.23 6.5 2.23A9.04 9.04 0 0 1 12 5Z"/><path d="M8 14v.5"/><path d="M16 14v.5"/><path d="M11.25 16.25h1.5L12 17l-.75-.75Z"/></svg>`;
const PET_ICON_OTHER = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 16a3 3 0 0 1 2.24 5"/><path d="M18 12h.01"/><path d="M18 21h-8a4 4 0 0 1-4-4 7 7 0 0 1 7-7h.2L9.6 6.4a1 1 0 1 1 2.8-2.8L15.8 7h.2c3.3 0 6 2.7 6 6v1a2 2 0 0 1-2 2h-1a3 3 0 0 0-3 3"/><path d="M20 8.54V4a2 2 0 1 0-4 0v3"/><path d="M7.612 12.524a3 3 0 1 0-1.6 4.3"/></svg>`;
const petIcon = t => t === 'cat' ? PET_ICON_CAT : t === 'other' ? PET_ICON_OTHER : PET_ICON_DOG;

let bookingsUnsub = null;
let messagesUnsub = null;
let allBookings    = [];
let activeFilter   = 'today';
let activeBookingId = null;
let hideRover      = false;
let completedSortDesc = true;
let allSortMode = 'date'; // 'date' | 'recent'
let bookingSearch  = '';
let clientFilter   = null; // { id, name } when viewing a specific client's bookings
let dateEditMode   = false;       // bulk per-visit service/rate override mode in the detail panel
let dateEditSelected = new Set(); // ISO dates checked while in dateEditMode
// admin-only visit schedule times (localStorage only, never sent to Firestore)

const STATUS_LABELS = {
    pending:          'Pending',
    deposit_received: 'Reserved',
    paid:             'Confirmed',
    in_service:       'In Service',
    rejected:         'Declined',
    completed:        'Completed',
    confirmed:        'Confirmed',  // backward compat
    deleted:          'Deleted'
};
const STATUS_COLORS = {
    pending:          'status-pending',
    deposit_received: 'status-deposit',
    paid:             'status-paid',
    in_service:       'status-in-service',
    rejected:         'status-rejected',
    completed:        'status-completed',
    confirmed:        'status-paid',  // backward compat
    deleted:          'status-rejected'
};

// ─── INIT ─────────────────────────────────────────────────
function init() {
    if (bookingsUnsub) return; // already running
    const q = query(collection(db, 'bookings'), orderBy('createdAt', 'desc'));
    bookingsUnsub = onSnapshot(q, snap => {
        allBookings = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        renderAdminBookings();
        if (activeBookingId) {
            const updated = allBookings.find(b => b.id === activeBookingId);
            if (updated) {
                let panel = document.getElementById('adminInlineDetail');
                if (!panel) {
                    // list rebuild removed the panel — re-insert it
                    const card = document.querySelector(`.admin-booking-card[data-booking-id="${activeBookingId}"]`);
                    if (card) {
                        panel = document.createElement('div');
                        panel.id = 'adminInlineDetail';
                        panel.className = 'admin-booking-inline-detail';
                        card.parentNode.insertBefore(panel, card.nextSibling);
                    }
                }
                if (panel) {
                    renderDetail(updated, panel);
                    loadAdminMessages(activeBookingId);
                }
            }
        }
    }, err => {
        document.getElementById('adminBookingsList').innerHTML =
            '<p class="empty-msg">Unable to load bookings. Check Firestore rules.</p>';
        console.error(err);
    });
}

// ─── FILTER ──────────────────────────────────────────────
function setFilter(filter) {
    activeFilter = filter;
    document.querySelectorAll('.filter-chip[data-filter]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.filter === filter);
    });
    renderAdminBookings();
}

function setBookingSearch(val) {
    bookingSearch = val.trim().toLowerCase();
    renderAdminBookings();
}

function filterByClient(clientId, clientName) {
    clientFilter = { id: clientId, name: clientName };
    bookingSearch = '';
    const searchEl = document.querySelector('#adminTabBookings .client-search-input');
    if (searchEl) searchEl.value = '';
    renderAdminBookings();
}

function clearClientFilter() {
    clientFilter = null;
    renderAdminBookings();
}

function toggleHideRover() {
    hideRover = !hideRover;
    const btn = document.getElementById('hideRoverBtn');
    if (btn) btn.classList.toggle('active', hideRover);
    renderAdminBookings();
}

function toggleCompletedSort() {
    completedSortDesc = !completedSortDesc;
    const btn = document.getElementById('completedSortBtn');
    if (btn) btn.textContent = completedSortDesc ? '↓ Newest first' : '↑ Oldest first';
    renderAdminBookings();
}

function toggleAllSort() {
    allSortMode = allSortMode === 'date' ? 'recent' : 'date';
    renderAdminBookings();
}

// ─── TODAY'S VISITS ───────────────────────────────────────
function getTodayISO() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
}

function getSlotStartTime(slotStr) {
    if (!slotStr || slotStr === 'anytime') return '';
    const clean = slotStr.replace(/\|\d+$/, '');
    const start = clean.split('~')[0];
    return start && start.match(/^\d{2}:\d{2}$/) ? start : '';
}

function getEffectiveEndTime(adminTime, slotStart, slotStr) {
    const start = adminTime || slotStart;
    if (!start) return '';
    const durMatch = slotStr?.match(/\|(\d+)$/);
    const dur = durMatch ? parseInt(durMatch[1]) : 30;
    const [h, m] = start.split(':').map(Number);
    const totalMin = h * 60 + m + dur;
    return `${String(Math.floor(totalMin / 60) % 24).padStart(2,'0')}:${String(totalMin % 60).padStart(2,'0')}`;
}

let _dragKey = null;

function onTvcDragStart(e, key) {
    _dragKey = key;
    e.dataTransfer.effectAllowed = 'move';
    setTimeout(() => {
        const el = document.querySelector(`.tvc-row[data-key="${CSS.escape(key)}"]`);
        if (el) el.classList.add('tvc-dragging');
    }, 0);
}

function onTvcDragOver(e) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
}

function onTvcDragEnter(e, rowEl) {
    if (rowEl.dataset.key === _dragKey) return;
    document.querySelectorAll('.tvc-row').forEach(r => r.classList.remove('tvc-drop-target'));
    rowEl.classList.add('tvc-drop-target');
}

function onTvcDrop(e, endTime, targetKey) {
    e.preventDefault();
    document.querySelectorAll('.tvc-row').forEach(r => r.classList.remove('tvc-drop-target', 'tvc-dragging'));
    if (!_dragKey || _dragKey === targetKey || !endTime) { _dragKey = null; return; }
    setVisitTime(_dragKey, endTime);
    _dragKey = null;
}

function onTvcDragEnd() {
    document.querySelectorAll('.tvc-row').forEach(r => r.classList.remove('tvc-drop-target', 'tvc-dragging'));
    _dragKey = null;
}

function loadTodayTimes() {
    try { return JSON.parse(localStorage.getItem('wylie_visit_times') || '{}'); } catch { return {}; }
}
function saveTodayTimes(obj) {
    localStorage.setItem('wylie_visit_times', JSON.stringify(obj));
}
function setVisitTime(key, val) {
    const obj = loadTodayTimes();
    if (val) obj[key] = val; else delete obj[key];
    saveTodayTimes(obj);
    renderAdminBookings();
}
function parseAdminTime(str) {
    if (!str) return '';
    const m1 = str.match(/^(\d{1,2}):(\d{2})\s*(am|pm)?$/i);
    if (m1) {
        let h = parseInt(m1[1]);
        const min = m1[2];
        const ap = (m1[3] || '').toLowerCase();
        if (ap === 'pm' && h < 12) h += 12;
        if (ap === 'am' && h === 12) h = 0;
        return `${String(h).padStart(2,'0')}:${min}`;
    }
    const m2 = str.match(/^(\d{3,4})$/);
    if (m2) {
        const s = m2[1].padStart(4,'0');
        return `${s.slice(0,2)}:${s.slice(2)}`;
    }
    return '';
}
function fmt12h(hhmm) {
    if (!hhmm) return '—';
    const [h, m] = hhmm.split(':').map(Number);
    return `${h % 12 || 12}:${String(m).padStart(2,'0')} ${h >= 12 ? 'PM' : 'AM'}`;
}
// ─── ADMIN TIME PICKER ───────────────────────────────────
const ATP_H = 44;
let _atpDrag  = null;
let _atpKey   = null;
let _atpTimer = null;

(function() {
    document.addEventListener('mousemove', e => {
        if (!_atpDrag) return;
        _atpDrag.col.scrollTop = _atpDrag.startScrollTop - (e.clientY - _atpDrag.startY);
    });
    document.addEventListener('mouseup', () => {
        if (!_atpDrag) return;
        const { col } = _atpDrag;
        col.style.scrollSnapType = '';
        _atpDrag = null;
        col.style.cursor = '';
        col.scrollTo({ top: Math.round(col.scrollTop / ATP_H) * ATP_H, behavior: 'smooth' });
    });
})();

function _getOrCreateAtpPicker() {
    let el = document.getElementById('adminTimePicker');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'adminTimePicker';
    el.className = 'atp-overlay';
    const hrItems  = [1,2,3,4,5,6,7,8,9,10,11,12].map(h => `<div class="tp-item" data-val="${h}">${h}</div>`).join('');
    const minItems = ['00','15','30','45'].map(m => `<div class="tp-item" data-val="${m}">${m}</div>`).join('');
    el.innerHTML = `
        <div class="tp-picker-body">
            <div class="tp-sel-bar"></div>
            <div class="tp-cols">
                <div class="tp-col" id="atpAmpm" onscroll="AdminBookings.atpOnScroll()">
                    <div class="tp-item" data-val="AM">AM</div>
                    <div class="tp-item" data-val="PM">PM</div>
                </div>
                <div class="tp-col" id="atpHr" onscroll="AdminBookings.atpOnScroll()">${hrItems}</div>
                <div class="tp-col" id="atpMin" onscroll="AdminBookings.atpOnScroll()">${minItems}</div>
            </div>
            <div class="tp-fade-t"></div>
            <div class="tp-fade-b"></div>
        </div>
        <div class="atp-footer">
            <button class="atp-btn-clear" onclick="AdminBookings.atpClear()">Clear</button>
            <button class="atp-btn-confirm" onclick="AdminBookings.atpConfirm()">Set Time</button>
        </div>`;
    document.body.appendChild(el);
    el.querySelectorAll('.tp-col').forEach(col => {
        col.addEventListener('mousedown', e => {
            col.style.scrollSnapType = 'none';
            _atpDrag = { col, startY: e.clientY, startScrollTop: col.scrollTop };
            col.style.cursor = 'grabbing';
            e.preventDefault();
        });
    });
    return el;
}

function _atpScrollTo(colId, val) {
    const col = document.getElementById(colId);
    if (!col) return;
    const items = col.querySelectorAll('.tp-item');
    for (let i = 0; i < items.length; i++) {
        if (items[i].dataset.val === val) { col.scrollTop = i * ATP_H; return; }
    }
}

function openAdminTimePicker(key, current, triggerEl) {
    _atpKey = key;
    const picker = _getOrCreateAtpPicker();
    const rect = triggerEl.getBoundingClientRect();
    picker.style.top  = (rect.bottom + 6) + 'px';
    picker.style.left = Math.max(4, rect.left) + 'px';
    picker.style.display = 'block';
    const hr24 = current ? parseInt(current.split(':')[0]) : 9;
    const minRaw = current ? (current.split(':')[1] || '00') : '00';
    const minSnapped = ['00','15','30','45'].reduce((b, m) =>
        Math.abs(parseInt(m) - parseInt(minRaw)) < Math.abs(parseInt(b) - parseInt(minRaw)) ? m : b, '00');
    _atpScrollTo('atpAmpm', hr24 >= 12 ? 'PM' : 'AM');
    _atpScrollTo('atpHr',   String(hr24 % 12 || 12));
    _atpScrollTo('atpMin',  minSnapped);
    setTimeout(() => {
        const handler = e => {
            if (!picker.contains(e.target) && !triggerEl.contains(e.target)) {
                atpClose();
                document.removeEventListener('click', handler);
            }
        };
        document.addEventListener('click', handler);
    }, 0);
}

function atpOnScroll() {
    clearTimeout(_atpTimer);
    _atpTimer = setTimeout(() => {
        ['atpAmpm','atpHr','atpMin'].forEach(id => {
            const col = document.getElementById(id);
            if (col) col.scrollTo({ top: Math.round(col.scrollTop / ATP_H) * ATP_H, behavior: 'smooth' });
        });
    }, 150);
}

function _atpReadTime() {
    const getVal = id => {
        const col = document.getElementById(id);
        if (!col) return null;
        return col.querySelectorAll('.tp-item')[Math.round(col.scrollTop / ATP_H)]?.dataset.val;
    };
    const ampm = getVal('atpAmpm') || 'AM';
    const hr12 = parseInt(getVal('atpHr') || '12');
    const min  = getVal('atpMin') || '00';
    let hr24 = hr12 % 12;
    if (ampm === 'PM') hr24 += 12;
    return `${String(hr24).padStart(2,'0')}:${min}`;
}

function atpConfirm() {
    if (!_atpKey) return;
    setVisitTime(_atpKey, _atpReadTime());
    atpClose();
}

function atpClear() {
    if (!_atpKey) return;
    setVisitTime(_atpKey, '');
    atpClose();
}

function atpClose() {
    const picker = document.getElementById('adminTimePicker');
    if (picker) picker.style.display = 'none';
    _atpKey = null;
}

function editVisitTime(key, current, triggerEl) {
    openAdminTimePicker(key, current, triggerEl || document.body);
}

function renderTodaySection(outerContainer) {
    const today = getTodayISO();
    const todayLabel = new Date(today + 'T12:00:00').toLocaleDateString('en-US', { weekday:'long', month:'long', day:'numeric' });
    const ACTIVE_STATUSES = ['pending','deposit_received','paid','in_service','confirmed'];
    const times = loadTodayTimes();

    const bookings = allBookings.filter(b => {
        if (!ACTIVE_STATUSES.includes(b.status)) return false;
        if (hideRover && b.isRover) return false;
        if (b.dateTimes) return Object.keys(b.dateTimes).includes(today);
        if (b.dates) return b.dates.includes(today);
        return false;
    });

    // Expand each booking's slots into individual visit items
    const items = [];
    bookings.forEach(b => {
        const slots = (b.dateTimes?.[today] || []).filter(Boolean);
        if (slots.length === 0) {
            const key = `${today}|${b.id}|0`;
            items.push({ b, slotIdx: 0, slotStr: '', key, adminTime: times[key] || '', slotStart: '' });
        } else {
            slots.forEach((slotStr, slotIdx) => {
                const key = `${today}|${b.id}|${slotIdx}`;
                items.push({ b, slotIdx, slotStr, key, adminTime: times[key] || '', slotStart: getSlotStartTime(slotStr) });
            });
        }
    });

    // Sort by effective time (admin override → slot start → unset last)
    items.sort((a, b) => {
        const ta = a.adminTime || a.slotStart || '99:99';
        const tb = b.adminTime || b.slotStart || '99:99';
        return ta.localeCompare(tb);
    });

    const sec = document.createElement('div');
    sec.className = 'today-visits-section';
    sec.innerHTML = `
        <div class="today-visits-header">
            <div>
                <div class="today-visits-title">Today's Visits</div>
                <div class="today-visits-date">${escHtml(todayLabel)}</div>
            </div>
        </div>
        <div class="today-visits-list" id="todayVisitsList"></div>`;
    outerContainer.appendChild(sec);

    const list = sec.querySelector('#todayVisitsList');
    if (items.length === 0) {
        list.innerHTML = '<p class="today-empty">No visits scheduled for today.</p>';
        return;
    }

    items.forEach(({ b, slotStr, key, adminTime, slotStart }) => {
        const allPets = b.pets || [];
        const petNames = allPets.map(p => p.name).filter(Boolean).join(', ') || '—';
        const avatarHtml = allPets.length
            ? allPets.map(p => p.photoUrl
                ? `<img class="abc-pet-avatar" src="${escHtml(p.photoUrl)}" alt="${escHtml(p.name||'')}">`
                : `<div class="abc-pet-avatar abc-pet-emoji">${petIcon(p.type)}</div>`
              ).join('')
            : `<div class="abc-pet-avatar abc-pet-emoji">${PET_ICON_DOG}</div>`;

        const effectiveTime = adminTime || slotStart;
        const isOverridden = !!adminTime;
        const endTime = getEffectiveEndTime(adminTime, slotStart, slotStr);
        const slotTimeLabel = slotStr ? fmtSlot(slotStr) : '—';
        const pencil = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>`;
        const dragHandle = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="5" r="1" fill="currentColor"/><circle cx="9" cy="12" r="1" fill="currentColor"/><circle cx="9" cy="19" r="1" fill="currentColor"/><circle cx="15" cy="5" r="1" fill="currentColor"/><circle cx="15" cy="12" r="1" fill="currentColor"/><circle cx="15" cy="19" r="1" fill="currentColor"/></svg>`;

        const row = document.createElement('div');
        row.className = 'tvc-row';
        row.draggable = true;
        row.dataset.key = key;
        row.dataset.endTime = endTime;
        row.ondragstart = (e) => AdminBookings.onTvcDragStart(e, key);
        row.ondragover  = (e) => AdminBookings.onTvcDragOver(e);
        row.ondragenter = (e) => AdminBookings.onTvcDragEnter(e, row);
        row.ondrop      = (e) => AdminBookings.onTvcDrop(e, endTime, key);
        row.ondragend   = ()  => AdminBookings.onTvcDragEnd();
        row.innerHTML = `
            <div class="tvc-admin-time" onclick="AdminBookings.editVisitTime('${escHtml(key)}','${escHtml(adminTime)}',this)">
                <span class="tvc-admin-time-label${isOverridden ? ' overridden' : ''}">${effectiveTime ? escHtml(fmt12h(effectiveTime)) : '—'}</span>
                ${pencil}
            </div>
            <div class="today-visit-card${b.id === activeBookingId ? ' active' : ''}" data-booking-id="${b.id}">
                <div class="tvc-body">
                    <div class="abc-avatar-stack">${avatarHtml}</div>
                    <span class="tvc-pet">${escHtml(petNames)}</span>
                    <div class="tvc-time-row">
                        ${(()=>{const d=String(b.duration||30);return d.includes('&')?`<span class="tvc-service">${d}</span>`:parseInt(d)===60?`<span class="tvc-service">60 min</span>`:''})()}
                        <span class="tvc-slot-time">${escHtml(slotTimeLabel)}</span>
                    </div>
                    <span class="tvc-drag-handle">${dragHandle}</span>
                </div>
            </div>`;

        // Card click opens detail (exclude click on admin-time area)
        row.querySelector('.today-visit-card').onclick = () => openDetail(b.id);
        list.appendChild(row);
    });
}

// ─── LIST ─────────────────────────────────────────────────
function renderAdminBookings() {
    const container = document.getElementById('adminBookingsList');
    if (!container) return;

    container.innerHTML = '';
    if (activeFilter === 'today' && !clientFilter) renderTodaySection(container);

    // Client filter banner
    const bannerEl = document.getElementById('clientFilterBanner');
    if (bannerEl) {
        if (clientFilter) {
            bannerEl.style.display = '';
            const nameEl = bannerEl.querySelector('.cfb-name');
            if (nameEl) nameEl.textContent = clientFilter.name;
        } else {
            bannerEl.style.display = 'none';
        }
    }

    const ACTIVE_STATUSES = ['pending','deposit_received','paid','in_service','confirmed'];
    let filtered;
    if (clientFilter) {
        // Show ALL statuses for this client
        filtered = allBookings.filter(b =>
            (b.clientId === clientFilter.id) ||
            (b.clientName || '').toLowerCase() === clientFilter.name.toLowerCase()
        );
    } else {
        filtered = (activeFilter === 'all' || activeFilter === 'today')
            ? allBookings.filter(b => ACTIVE_STATUSES.includes(b.status))
            : allBookings.filter(b => b.status === activeFilter);
    }
    if (hideRover) filtered = filtered.filter(b => !b.isRover);
    if (bookingSearch) {
        filtered = filtered.filter(b => {
            const nameMatch = (b.clientName || '').toLowerCase().includes(bookingSearch);
            const petMatch  = (b.pets || []).some(p => (p.name || '').toLowerCase().includes(bookingSearch));
            return nameMatch || petMatch;
        });
    }

    if (filtered.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'empty-msg';
        empty.textContent = `No ${activeFilter === 'all' ? '' : activeFilter + ' '}bookings yet.`;
        container.appendChild(empty);
        return;
    }
    // Group by first service date
    function getFirstDate(b) {
        if (b.dateTimes && Object.keys(b.dateTimes).length) return Object.keys(b.dateTimes).sort()[0];
        if (b.dates && b.dates.length) return b.dates[0];
        if (b.datesText) {
            const m = b.datesText.trim().match(/(\w+ \d+,?\s*\d+)/);
            return m ? m[1] : '9999-12-31';
        }
        return '9999-12-31';
    }
    const isCompleted = activeFilter === 'completed';
    const isAll       = activeFilter === 'all' || activeFilter === 'today';

    if (isAll && allSortMode === 'recent') {
        filtered.sort((a, b) => {
            const ta = (a.updatedAt || a.createdAt)?.toMillis?.() ?? 0;
            const tb = (b.updatedAt || b.createdAt)?.toMillis?.() ?? 0;
            return tb - ta;
        });
    } else {
        filtered.sort((a, b) => {
            const cmp = getFirstDate(a).localeCompare(getFirstDate(b));
            return isCompleted && completedSortDesc ? -cmp : cmp;
        });
    }

    // Sort toggle button for completed
    const existing = document.getElementById('completedSortBtn');
    if (isCompleted) {
        if (!existing) {
            const btn = document.createElement('button');
            btn.id = 'completedSortBtn';
            btn.className = 'filter-chip active';
            btn.style.marginBottom = '8px';
            btn.textContent = completedSortDesc ? '↓ Newest first' : '↑ Oldest first';
            btn.onclick = () => AdminBookings.toggleCompletedSort();
            container.parentNode.insertBefore(btn, container);
        } else {
            existing.textContent = completedSortDesc ? '↓ Newest first' : '↑ Oldest first';
        }
    } else {
        if (existing) existing.remove();
    }

    // Sort toggle button for All / Today's
    const existingAllSort = document.getElementById('allSortBtn');
    if (isAll) {
        if (!existingAllSort) {
            const btn = document.createElement('button');
            btn.id = 'allSortBtn';
            btn.className = 'filter-chip' + (allSortMode === 'recent' ? ' active' : '');
            btn.style.marginBottom = '8px';
            btn.textContent = allSortMode === 'recent' ? '↓ Recently updated' : '↕ Sort by date';
            btn.onclick = () => AdminBookings.toggleAllSort();
            container.parentNode.insertBefore(btn, container);
        } else {
            existingAllSort.textContent = allSortMode === 'recent' ? '↓ Recently updated' : '↕ Sort by date';
            existingAllSort.classList.toggle('active', allSortMode === 'recent');
        }
    } else {
        if (existingAllSort) existingAllSort.remove();
    }

    // Build date groups
    const groups = {};
    const groupOrder = [];
    filtered.forEach(b => {
        const iso = getFirstDate(b);
        if (!groups[iso]) { groups[iso] = []; groupOrder.push(iso); }
        groups[iso].push(b);
    });

    groupOrder.forEach(iso => {
        // Date label
        let dateLabel = iso;
        try {
            const d = new Date(iso + (iso.length === 10 ? 'T12:00:00' : ''));
            dateLabel = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        } catch(e) {}

        const group = document.createElement('div');
        group.className = 'abc-timeline-group';
        group.innerHTML = `
            <div class="abc-timeline-date">
                <div class="abc-timeline-dot"></div>
                <span>${dateLabel}</span>
            </div>
            <div class="abc-timeline-cards" id="tg_${iso.replace(/\W/g,'_')}"></div>`;
        container.appendChild(group);

        const cardsEl = group.querySelector('.abc-timeline-cards');
        groups[iso].forEach(b => {
            // Build date display: bold date, normal time
            let cardDate = '';
            if (b.dateTimes && Object.keys(b.dateTimes).length) {
                const firstIso = Object.keys(b.dateTimes).sort()[0];
                const d = new Date(firstIso + 'T12:00:00');
                const dl = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
                const slots = (b.dateTimes[firstIso] || []).filter(Boolean).sort();
                const times = slots.map(t => fmtSlot(t)).join(', ');
                cardDate = `<strong>${escHtml(dl)}</strong>${times ? ' · ' + escHtml(times) : ''}`;
            } else if (b.datesText) {
                const fl = b.datesText.trim().split('\n')[0];
                const ci = fl.indexOf(':');
                cardDate = ci > 0
                    ? `<strong>${escHtml(fl.slice(0, ci))}</strong>${escHtml(fl.slice(ci))}`
                    : `<strong>${escHtml(fl)}</strong>`;
            } else {
                cardDate = '—';
            }
            const allPets = b.pets || [];
            const avatarStackHtml = allPets.length
                ? allPets.map(p => p.photoUrl
                    ? `<img class="abc-pet-avatar" src="${escHtml(p.photoUrl)}" alt="${escHtml(p.name || '')}">`
                    : `<div class="abc-pet-avatar abc-pet-emoji">${petIcon(p.type)}</div>`
                  ).join('')
                : `<div class="abc-pet-avatar abc-pet-emoji">${PET_ICON_DOG}</div>`;
            const petNames = allPets.map(p => p.name).filter(Boolean).join(', ') || '—';
            const card = document.createElement('div');
            card.className = 'admin-booking-card' + (b.id === activeBookingId ? ' active' : '') + (b.isRover ? ' rover-card' : '');
            card.dataset.bookingId = b.id;
            card.onclick = () => openDetail(b.id);
            card.innerHTML = `
                <div class="abc-layout">
                    <div class="abc-left">
                        <div class="abc-avatar-stack">${avatarStackHtml}</div>
                        <div class="abc-left-text">
                            <span class="abc-petname">${escHtml(petNames)}</span>
                            <span class="abc-ownername">${escHtml(b.clientName || '—')}</span>
                        </div>
                    </div>
                    <div class="abc-right">
                        <div class="abc-service">${escHtml(b.service || '')} · ${String(b.duration || 30).includes('&') ? b.duration : (b.duration || 30) + ' min'}</div>
                        <div style="margin-bottom:4px"><span class="status-badge ${STATUS_COLORS[b.status] || 'status-pending'}">${STATUS_LABELS[b.status] || 'Pending'}</span>${b.isRover ? '<span class="rover-badge">Rover</span>' : ''}</div>
                        <div class="abc-dates">${cardDate}</div>
                        <div class="abc-price">${b.finalTotal != null ? `$${b.finalTotal}` : `$${calcBaseTotal(b) || b.total || 0}`}</div>
                    </div>
                </div>`;
            cardsEl.appendChild(card);
        });
    });
}

// ─── DETAIL ───────────────────────────────────────────────
function openDetail(bookingId) {
    // If same card clicked again, close it
    if (activeBookingId === bookingId) { closeDetail(); return; }

    // Remove any existing inline detail
    const existing = document.getElementById('adminInlineDetail');
    if (existing) existing.remove();

    activeBookingId = bookingId;
    dateEditMode = false;
    dateEditSelected = new Set();
    renderAdminBookings(); // re-render to mark active card

    // Find the card and insert detail below it
    const card = document.querySelector(`.admin-booking-card[data-booking-id="${bookingId}"]`);
    if (!card) return;

    const panel = document.createElement('div');
    panel.id = 'adminInlineDetail';
    panel.className = 'admin-booking-inline-detail';
    panel.innerHTML = '<div class="detail-loading">Loading...</div>';
    card.parentNode.insertBefore(panel, card.nextSibling);
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });

    getDoc(doc(db, 'bookings', bookingId)).then(snap => {
        if (!snap.exists()) { panel.innerHTML = '<p>Booking not found.</p>'; return; }
        const b = { id: snap.id, ...snap.data() };
        renderDetail(b, panel);
        loadAdminMessages(bookingId);
    });
}

function closeDetail() {
    activeBookingId = null;
    dateEditMode = false;
    dateEditSelected = new Set();
    if (messagesUnsub) { messagesUnsub(); messagesUnsub = null; }
    const panel = document.getElementById('adminInlineDetail');
    if (panel) panel.remove();
    renderAdminBookings();
}

const PRICING = {
    dropin:  { base: 23, addon60: 20, holiday: 31, extraDog: 9, cat: 23, extraCat: 9 },
    walking: { base: 26, addon60: 23, holiday: 34, extraDog: 9 }
};

const HOLIDAY_RANGES = [
    ['2026-05-22', '2026-05-25'],
    ['2026-06-19', '2026-06-21'],
    ['2026-07-03', '2026-07-05'],
    ['2026-09-04', '2026-09-07'],
    ['2026-11-26', '2026-11-29'],
    ['2026-12-24', '2027-01-03'],
    ['2027-01-15', '2027-01-18'],
    ['2027-02-12', '2027-02-15'],
    ['2027-03-26', '2027-03-29'],
    ['2027-05-28', '2027-05-31'],
    ['2027-06-18', '2027-06-20'],
    ['2027-07-01', '2027-07-05'],
    ['2027-09-03', '2027-09-06'],
    ['2027-11-24', '2027-11-28'],
    ['2027-12-23', '2028-01-02'],
];

function isHolidayBooking(dates) {
    return (dates || []).some(iso =>
        HOLIDAY_RANGES.some(([s, e]) => iso >= s && iso <= e)
    );
}

function fmt12(t) {
    if (!t) return 'TBD';
    const parts = t.split(':');
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    if (isNaN(h) || isNaN(m)) return t;
    return `${h % 12 || 12}:${String(m).padStart(2,'0')} ${h >= 12 ? 'PM' : 'AM'}`;
}

function fmtSlot(t) {
    if (!t) return 'TBD';
    // strip combo duration tag (e.g. "14:00|60" or "09:00~11:00|30")
    const durMatch = t.match(/\|(\d+)$/);
    const durLabel = durMatch ? ` (${durMatch[1]} min)` : '';
    const clean = t.replace(/\|\d+$/, '');
    if (clean.includes('~')) {
        const [s, e] = clean.split('~');
        if (!e) return `Arrive ${fmt12(s)}${durLabel}`;
        const sH = Number(s.split(':')[0]);
        const eH = Number(e.split(':')[0]);
        const sMin = String(Number(s.split(':')[1])).padStart(2, '0');
        const sAmPm = sH >= 12 ? 'PM' : 'AM';
        const eFmt = fmt12(e);
        const sFmt = `${sH % 12 || 12}:${sMin}`;
        return (sAmPm === (eH >= 12 ? 'PM' : 'AM')
            ? `Arrive ${sFmt} – ${eFmt}`
            : `Arrive ${sFmt} ${sAmPm} – ${eFmt}`) + durLabel;
    }
    return fmt12(clean) + durLabel;
}

function renderScheduleHtml(b) {
    // Newest format: dateTimes object {iso: [time, ...]}
    if (b.dateTimes && Object.keys(b.dateTimes).length > 0) {
        const defaultService = b.service || 'Drop-In Visit';
        const overrides = b.dateOverrides || {};
        return Object.keys(b.dateTimes).sort().map(iso => {
            const d = new Date(iso + 'T12:00:00');
            const dateLabel = d.toLocaleDateString('en-US', { weekday:'long', month:'long', day:'numeric' });
            const slots = [...(b.dateTimes[iso] || [])].filter(Boolean).sort();
            const timesHtml = slots.length
                ? `<div class="detail-sched-times-row">${slots.map(t => `<span class="detail-sched-time">${fmtSlot(t)}</span>`).join('')}</div>`
                : '<div class="detail-sched-times-row"><span class="detail-sched-time">TBD</span></div>';
            const ov = overrides[iso] || {};
            let dateLabelHtml;
            if (dateEditMode) {
                const checked = dateEditSelected.has(iso) ? 'checked' : '';
                dateLabelHtml = `<label class="detail-sched-check">
                    <input type="checkbox" ${checked} onchange="AdminBookings.toggleDateSelect('${iso}', this.checked)">
                    <span class="detail-sched-date">${escHtml(dateLabel)}</span>
                </label>`;
            } else {
                const badgeParts = [];
                if (ov.service && ov.service !== defaultService) badgeParts.push(ov.service);
                if (ov.regularRate) badgeParts.push('Regular rate');
                const badgeHtml = badgeParts.length
                    ? `<span class="detail-sched-override-badge">${escHtml(badgeParts.join(' · '))}</span>`
                    : '';
                dateLabelHtml = `<div class="detail-sched-date">${escHtml(dateLabel)}</div>${badgeHtml}`;
            }
            return `<div class="detail-sched-block"><div class="detail-sched-date-row">${dateLabelHtml}</div>${timesHtml}</div>`;
        }).join('');
    }
    // Legacy: dates[] + times[]
    if (b.dates && b.dates.length > 0) {
        const times = b.times && b.times.length ? b.times : [];
        return b.dates.map(iso => {
            const d = new Date(iso + 'T12:00:00');
            const dateLabel = d.toLocaleDateString('en-US', { weekday:'long', month:'long', day:'numeric' });
            const timesHtml = times.length
                ? times.map(t => `<div class="detail-sched-time">${fmt12(t)}</div>`).join('')
                : '<div class="detail-sched-time">TBD</div>';
            return `<div class="detail-sched-block"><div class="detail-sched-date">${escHtml(dateLabel)}</div>${timesHtml}</div>`;
        }).join('');
    }
    // Oldest format: datesText
    return `<pre class="detail-dates">${escHtml((b.datesText || '—').trim())}</pre>`;
}

function _calcAgeFromDate(iso) {
    if (!iso) return '';
    const now = new Date(), bd = new Date(iso + 'T00:00:00');
    let m = (now.getFullYear() - bd.getFullYear()) * 12 + (now.getMonth() - bd.getMonth());
    if (now.getDate() < bd.getDate()) m--;
    if (m < 0) return '';
    const y = Math.floor(m / 12), mo = m % 12;
    if (y === 0) return `${mo}mo`;
    return mo ? `${y}yr ${mo}mo` : `${y}yr`;
}

function renderPetsHtml(pets, bookingId) {
    if (!pets || pets.length === 0) return '<p style="color:var(--brown-mid);padding:8px 0">No pets listed.</p>';
    const items = pets.map((p, i) => {
        const emoji = petIcon(p.type);
        const avatar = p.photoUrl
            ? `<img class="detail-pet-avatar" src="${escHtml(p.photoUrl)}" alt="${escHtml(p.name || '')}">`
            : `<div class="detail-pet-emoji">${emoji}</div>`;
        const ageStr = _calcAgeFromDate(p.birthDate || p.birthday)
            || (p.age || [p.ageYears ? p.ageYears + 'yr' : '', p.ageMonths ? p.ageMonths + 'mo' : ''].filter(Boolean).join(' '));
        const metaParts = [
            p.gender || p.sex,
            p.weight ? p.weight + ' lbs' : '',
            ageStr
        ].filter(Boolean);
        const selAttr = bookingId ? ` data-pet-idx="${i}" data-selected="true" onclick="this.dataset.selected=this.dataset.selected==='true'?'false':'true';this.classList.toggle('pet-row-selected')"` : '';
        return `
            <div class="detail-pet-row${bookingId ? ' pet-row-selected' : ''}"${selAttr} style="${bookingId ? 'cursor:pointer' : ''}">
                ${avatar}
                <div class="detail-pet-name">${escHtml(p.name || '—')}</div>
                ${p.breed ? `<div class="detail-pet-breed">${escHtml(p.breed)}</div>` : ''}
                ${metaParts.length ? `<div class="detail-pet-meta">${escHtml(metaParts.join(' · '))}</div>` : ''}
            </div>`;
    }).join('');
    return `<div class="detail-pets-wrap">${items}</div>`;
}

function getNumVisitsFromBooking(b) {
    let n = 0;
    if (b.dateTimes) {
        for (const slots of Object.values(b.dateTimes)) n += Math.max(1, (slots || []).filter(Boolean).length);
    } else if (b.dates) {
        n = (b.dates.length || 1) * Math.max(1, b.times?.length || 1);
    }
    return n || 1;
}

function _getComboSlotCounts(b) {
    let num30 = 0, num60 = 0;
    if (b.dateTimes) {
        for (const slots of Object.values(b.dateTimes)) {
            for (const slot of (slots || []).filter(Boolean)) {
                if (/\|60$/.test(slot)) num60++; else num30++;
            }
        }
    } else {
        num30 = b.priceBreakdown?.num30 || 0;
        num60 = b.priceBreakdown?.num60 || 0;
    }
    return { num30, num60 };
}

function renderChargesHtml(b) {
    const pets = b.pets || [];
    const service = b.service || 'Drop-In Visit';
    const durationStr = String(b.duration || '30');
    const isCombo = durationStr.includes('&') || durationStr.toLowerCase().includes('combo');
    const p = service === 'Dog Walking' ? PRICING.walking : PRICING.dropin;
    const is60 = !isCombo && parseInt(durationStr) === 60;
    const numVisits = getNumVisitsFromBooking(b);
    const adjs = b.adjustments || [];
    const { num30, num60 } = isCombo ? _getComboSlotCounts(b) : { num30: 0, num60: 0 };
    const { groups } = _getDateCharges(b);

    let petRows = '';
    let calcBase = 0;
    pets.forEach((pet, idx) => {
        if (idx === 0) {
            if (b.customBasePrice != null) {
                const baseRate = b.customBasePrice;
                const rateLabel = service + ' · Custom Rate';
                if (isCombo) {
                    const totalVisits = num30 + num60;
                    const petTotal = baseRate * totalVisits + p.addon60 * num60;
                    calcBase += petTotal;
                    petRows += `
                        <div class="detail-charge-row">
                            <div>
                                <div class="detail-charge-label">${escHtml(pet.name || '—')}</div>
                                <div class="detail-charge-sub">${escHtml(rateLabel)} · $${baseRate} × ${totalVisits} visit${totalVisits !== 1 ? 's' : ''}</div>
                                ${num60 > 0 ? `<div class="detail-charge-sub">60-min rate · $${p.addon60} × ${num60} visit${num60 !== 1 ? 's' : ''}</div>` : ''}
                            </div>
                            <div class="detail-charge-amount">$${petTotal}</div>
                        </div>`;
                } else {
                    const rate = baseRate + (is60 ? p.addon60 : 0);
                    const petTotal = rate * numVisits;
                    calcBase += petTotal;
                    petRows += `
                        <div class="detail-charge-row">
                            <div>
                                <div class="detail-charge-label">${escHtml(pet.name || '—')}</div>
                                <div class="detail-charge-sub">${escHtml(rateLabel)} · $${rate} × ${numVisits} visit${numVisits !== 1 ? 's' : ''}</div>
                            </div>
                            <div class="detail-charge-amount">$${petTotal}</div>
                        </div>`;
                }
            } else {
                let petTotal = 0;
                const subLines = groups.filter(g => g.num30 + g.num60 > 0).map(g => {
                    const gp = g.service === 'Dog Walking' ? PRICING.walking : PRICING.dropin;
                    const baseRate = g.isHoliday ? gp.holiday : ((g.service !== 'Dog Walking' && pet.type === 'cat') ? gp.cat : gp.base);
                    const visits = g.num30 + g.num60;
                    const amt = baseRate * g.num30 + (baseRate + gp.addon60) * g.num60;
                    petTotal += amt;
                    const rateLabel = g.isHoliday ? ' · Holiday Rate' : (groups.length > 1 ? ' · Regular Rate' : '');
                    const label = groups.length > 1 ? `${escHtml(g.service)}${rateLabel}` : escHtml(g.service) + rateLabel;
                    if (isCombo) {
                        return `<div class="detail-charge-sub">${label} · $${baseRate} × ${visits} visit${visits !== 1 ? 's' : ''}</div>`
                            + (g.num60 > 0 ? `<div class="detail-charge-sub">60-min rate · $${gp.addon60} × ${g.num60} visit${g.num60 !== 1 ? 's' : ''}</div>` : '');
                    }
                    const rate = baseRate + (g.num60 > 0 ? gp.addon60 : 0);
                    return `<div class="detail-charge-sub">${label} · $${rate} × ${visits} visit${visits !== 1 ? 's' : ''}</div>`;
                }).join('');
                calcBase += petTotal;
                petRows += `
                    <div class="detail-charge-row">
                        <div>
                            <div class="detail-charge-label">${escHtml(pet.name || '—')}</div>
                            ${subLines}
                        </div>
                        <div class="detail-charge-amount">$${petTotal}</div>
                    </div>`;
            }
        } else {
            const totalV = isCombo ? (num30 + num60) : numVisits;
            const rate = pet.type === 'cat' ? (PRICING.dropin.extraCat || PRICING.dropin.extraDog) : PRICING.dropin.extraDog;
            const petTotal = rate * totalV;
            calcBase += petTotal;
            petRows += `
                <div class="detail-charge-row">
                    <div>
                        <div class="detail-charge-label">${escHtml(pet.name || '—')}</div>
                        <div class="detail-charge-sub">Additional ${escHtml(pet.type || 'pet')} · $${rate} × ${totalV} visit${totalV !== 1 ? 's' : ''}</div>
                    </div>
                    <div class="detail-charge-amount">$${petTotal}</div>
                </div>`;
        }
    });

    // Use calculated base when pets exist; fall back to stored b.total when no pets
    const baseTotal = pets.length > 0 ? calcBase : (b.total || 0);

    let adjRows = '';
    let adjTotal = 0;
    adjs.forEach(a => {
        const v = a.type === 'per_visit' ? (a.visits || numVisits) : 1;
        const adjAmt = a.amount * v;
        adjTotal += adjAmt;
        const displayAmt = adjAmt >= 0 ? `+$${adjAmt}` : `-$${Math.abs(adjAmt)}`;
        adjRows += `
            <div class="detail-charge-row detail-adj-row">
                <div>
                    <div class="detail-charge-label">${escHtml(a.name)}</div>
                    <div class="detail-charge-sub">${a.type === 'per_visit' ? `$${a.amount} × ${v} visit${v !== 1 ? 's' : ''}` : 'One-time'}</div>
                </div>
                <div class="detail-charge-amount ${adjAmt >= 0 ? 'adj-charge' : 'adj-discount'}">${displayAmt}</div>
            </div>`;
    });

    const finalTotal = baseTotal + adjTotal;
    const totalLabel = adjs.length > 0 ? 'Final Total' : 'Total';

    if (pets.length === 0 && adjs.length === 0) {
        return `<div class="detail-charge-total"><span>Total</span><span>$${baseTotal}</span></div>`;
    }

    return petRows +
        (adjs.length > 0 ? `<div class="detail-charge-sub-total"><span>Base Total</span><span>$${baseTotal}</span></div>${adjRows}` : '') +
        `<div class="detail-charge-total"><span>${totalLabel}</span><span>$${finalTotal}</span></div>`;
}

function paymentRecordsHtml(b) {
    if (b.isRover) return '';
    const hasDeposit = b.depositDate || b.depositAmount != null;
    const hasFinal   = b.finalPaymentDate || b.finalPaymentAmount != null;
    const c          = b.cancellation;
    const hasCancel  = c && (c.refundAmount > 0 || c.tipAmount > 0);
    if (!hasDeposit && !hasFinal && !hasCancel) return '';
    return `<div class="payment-record">
        ${hasDeposit ? `<div class="payment-record-row">
            <span class="payment-record-label">Deposit</span>
            <div class="payment-record-right">
                <span class="payment-record-val">${b.depositAmount != null ? '$' + b.depositAmount : '—'} · ${b.depositDate || '—'}${b.depositMethod ? ' · ' + b.depositMethod : ''}</span>
                <button class="payment-edit-btn" onclick="AdminBookings.openEditPaymentModal('${b.id}','deposit')" title="Edit deposit">✎</button>
            </div>
        </div>` : ''}
        ${hasFinal ? `<div class="payment-record-row">
            <span class="payment-record-label">Final payment</span>
            <div class="payment-record-right">
                <span class="payment-record-val">${b.finalPaymentAmount != null ? '$' + b.finalPaymentAmount : '—'} · ${b.finalPaymentDate || '—'}${b.finalPaymentMethod ? ' · ' + b.finalPaymentMethod : ''}</span>
                <button class="payment-edit-btn" onclick="AdminBookings.openEditPaymentModal('${b.id}','final')" title="Edit final payment">✎</button>
            </div>
        </div>` : ''}
        ${hasCancel ? `<div class="payment-record-row" style="border-top:1px dashed var(--border);margin-top:4px;padding-top:6px">
            <span class="payment-record-label" style="color:${c.convertToTip ? '#b08060' : '#c0392b'}">${c.convertToTip ? 'Refund to Tip' : 'Refund'}</span>
            <div class="payment-record-right">
                <span class="payment-record-val" style="color:${c.convertToTip ? '#b08060' : '#c0392b'}">$${(c.convertToTip ? c.tipAmount : c.refundAmount).toFixed(2)}</span>
            </div>
        </div>` : ''}
    </div>`;
}

function renderDetail(b, panel) {
    if (b.isRover) panel.classList.add('rover-detail');
    else panel.classList.remove('rover-detail');
    const isPending         = b.status === 'pending';
    const isAccepted        = isPending && !!b.adminAccepted;
    const isDepositReceived = b.status === 'deposit_received';
    const isPaid            = b.status === 'paid';
    const isInService       = b.status === 'in_service';
    const isCompleted       = b.status === 'completed';
    const todayISO = new Date().toISOString().slice(0, 10);
    const pets = b.pets || [];
    let numVisits = 0;
    if (b.dateTimes) {
        for (const slots of Object.values(b.dateTimes)) {
            numVisits += Math.max(1, (slots || []).filter(Boolean).length);
        }
    } else if (b.dates) {
        numVisits = (b.dates.length || 1) * Math.max(1, b.times?.length || 1);
    }
    if (numVisits === 0) numVisits = 1;
    const petNames = pets.map(p => p.name).filter(Boolean).join(', ');

    panel.innerHTML = `
        <div class="detail-top-bar">
            <div class="detail-header-actions">
                ${b.status !== 'deleted' ? `
                <button class="detail-edit-btn detail-payment-copy-btn" onclick="AdminBookings.copyPaymentMessage('${b.id}')" title="Copy payment request">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8"/><path d="M12 18V6"/></svg>
                </button>
                <button class="detail-edit-btn" onclick="AdminCalendar.openEditBookingModal('${b.id}')" title="Edit booking">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                </button>
                <button class="detail-edit-btn" onclick="AdminBookings.openCloneModal('${b.id}')" title="Clone booking to new dates">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>
                </button>
                <button class="detail-export-btn" onclick="AdminBookings.exportImage('${b.id}')" title="Save as image">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                </button>
                <button class="detail-delete-btn" onclick="AdminBookings.deleteBooking('${b.id}','${escHtml(b.clientName||'this booking')}')" title="Delete booking">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 011-1h4a1 1 0 011 1v2"/></svg>
                </button>` : `
                <button class="admin-btn-secondary" style="font-size:12px;padding:4px 10px" onclick="AdminBookings.restoreBooking('${b.id}')">↩ Restore</button>
                <button class="detail-delete-btn" onclick="AdminBookings.permanentlyDeleteBooking('${b.id}','${escHtml(b.clientName||'this booking')}')" title="Permanently delete" style="color:#c0392b">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 011-1h4a1 1 0 011 1v2"/></svg>
                </button>`}
                <button class="detail-close" onclick="AdminBookings.closeDetail()">×</button>
            </div>
        </div>
        <div id="detail-export-content">
        <div class="detail-header">
            <h3 class="detail-title">${escHtml(b.clientName || '—')}</h3>
            <span class="status-badge ${STATUS_COLORS[b.status] || 'status-pending'}" id="detailStatusBadge">${STATUS_LABELS[b.status] || 'Pending'}</span>
        </div>

        <div class="detail-section">
            <div class="detail-section-label">Service</div>
            <div class="detail-service-summary">
                <strong>${escHtml(b.service || '')}</strong><br>
                ${numVisits} visit${numVisits !== 1 ? 's' : ''} · ${String(b.duration || 30).includes('&') ? b.duration : (b.duration || 30) + ' min'} each${petNames ? ' · ' + escHtml(petNames) : ''}
            </div>
        </div>

        <div class="detail-section">
            <div class="detail-section-label-row">
                <div class="detail-section-label">Service schedule</div>
                ${b.dateTimes && Object.keys(b.dateTimes).length > 0 ? `
                <button type="button" class="detail-sched-edit-btn no-export" onclick="AdminBookings.toggleDateEditMode('${b.id}')">${dateEditMode ? 'Done' : 'Edit rates'}</button>` : ''}
            </div>
            ${renderScheduleHtml(b)}
            ${dateEditMode && b.dateTimes && Object.keys(b.dateTimes).length > 0 ? renderDateEditToolbar(b) : ''}
        </div>

        <div class="detail-section">
            <div class="detail-section-label">Pets (${pets.length})</div>
            ${renderPetsHtml(pets, pets.length > 0 ? b.id : null)}
            ${pets.length > 0 && b.clientId ? `
            <button class="admin-btn-secondary no-export" style="margin-top:8px;font-size:12px" onclick="AdminBookings.savePetsToClient('${b.id}')">＋ 保存所选宠物到客户档案</button>` : ''}
        </div>

        <div class="detail-section">
            <div class="detail-section-label">Services &amp; Charges</div>
            ${renderChargesHtml(b)}
        </div>

        </div>

        <div class="detail-section">
            <div class="detail-section-label cancel-section-header" onclick="var bd=this.nextElementSibling;bd.classList.toggle('cancel-collapsed');this.querySelector('.cancel-chevron').classList.toggle('cancel-chevron-open')">
                Price Adjustments
                <span class="cancel-chevron">▾</span>
            </div>
            <div class="cancel-body cancel-collapsed">
            ${renderAdjustmentsHtml(b)}
            ${!isCompleted ? `<div class="adj-add-form">
                <input type="text" id="adjName" class="adj-input-name" placeholder="Reason (e.g. Special care fee)">
                <div class="adj-add-row">
                    <input type="number" id="adjAmount" class="adj-input-amt" placeholder="$ amount" step="0.01">
                    <select id="adjType" class="adj-select" onchange="AdminBookings.toggleAdjVisits()">
                        <option value="per_visit">Per visit</option>
                        <option value="one_time">One-time</option>
                    </select>
                    <button class="adj-add-btn" onclick="AdminBookings.addAdjustment('${b.id}')">+ Add</button>
                </div>
                <div id="adjVisitsWrap" class="adj-visits-wrap">
                    <span class="adj-visits-label">×</span>
                    <input type="number" id="adjVisits" class="adj-input-visits" placeholder="${getNumVisitsFromBooking(b)}" min="1" step="1" value="${getNumVisitsFromBooking(b)}">
                    <span class="adj-visits-label">visits</span>
                </div>
            </div>` : ''}
            </div>
        </div>

        ${b.status === 'completed' ? `
        <div class="detail-section">
            <div class="detail-section-label cancel-section-header" onclick="var bd=this.nextElementSibling;bd.classList.toggle('cancel-collapsed');this.querySelector('.cancel-chevron').classList.toggle('cancel-chevron-open')">
                Client Feedback
                <span class="cancel-chevron">▾</span>
            </div>
            <div class="cancel-body">
                ${b.hasReview ? `<div class="detail-row"><span>Review</span><span style="color:#2e7d32">✓ Submitted (pending approval)</span></div>` : '<div class="detail-row"><span>Review</span><span style="color:#999">Not yet submitted</span></div>'}
                <div class="detail-row" style="align-items:center">
                    <span>Tip</span>
                    <span style="display:flex;gap:6px;align-items:center">
                        ${b.tip != null ? `<span style="color:#2e7d32">$${b.tip > 0 ? b.tip : '0 (no tip)'}</span>` : ''}
                        <input type="number" id="adminTipInput_${b.id}" min="0" step="0.01"
                            placeholder="${b.tip != null ? 'Edit amount' : 'Enter tip ($)'}"
                            value="${b.tip != null ? b.tip : ''}"
                            style="width:110px;padding:4px 8px;border:1px solid #ddd;border-radius:6px;font-size:13px">
                        <button class="admin-btn-secondary" style="padding:4px 10px;font-size:12px"
                            onclick="AdminBookings.saveAdminTip('${b.id}')">Save</button>
                    </span>
                </div>
            </div>
        </div>` : ''}

        <div class="detail-section">
            <div class="detail-section-label cancel-section-header" onclick="var bd=this.nextElementSibling;bd.classList.toggle('cancel-collapsed');this.querySelector('.cancel-chevron').classList.toggle('cancel-chevron-open')">
                Contact
                <span class="cancel-chevron">▾</span>
            </div>
            <div class="cancel-body cancel-collapsed">
                <div class="detail-row"><span>Name</span><span>${escHtml(b.clientName || '—')}</span></div>
                <div class="detail-row"><span>Phone</span><span>${escHtml(b.clientPhone || '—')}</span></div>
                <div class="detail-row"><span>Email</span><span>${escHtml(b.clientEmail || '—')}</span></div>
                ${b.notes ? `<div class="detail-row"><span>Notes</span><span>${escHtml(b.notes)}</span></div>` : ''}
            </div>
        </div>

        ${(() => {
            const allC = window.AdminClients?.getAllClients?.() || [];
            const alreadyLinked = allC.find(c => c.id === b.clientId || (b.clientEmail && c.email === b.clientEmail));
            const addBtn = !alreadyLinked
                ? `<button class="admin-btn-secondary" style="margin-top:6px" onclick="AdminBookings.addToClients('${b.id}')">+ Add to Clients</button>`
                : '';
            const clientsWithUid = allC.filter(c => c.uid || c.id?.length >= 20);
            const linkSection = !b.clientId ? `
            <div style="margin-top:8px">
                <div style="font-size:11px;color:#999;text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">Link to Account</div>
                <div class="link-account-row">
                    <select id="linkClientSelect_${b.id}" class="admin-select">
                        <option value="">— Select account to link —</option>
                        ${clientsWithUid.map(c => `<option value="${c.id}">${escHtml(c.name || '')} (${escHtml(c.email || '')})</option>`).join('')}
                    </select>
                    <button class="admin-btn-secondary" onclick="AdminBookings.linkToAccount('${b.id}')">Link</button>
                </div>
            </div>` : '';
            return (addBtn || linkSection) ? `
        <div class="detail-section" style="padding:10px 0 4px">
            ${addBtn}
            ${linkSection}
        </div>` : '';
        })()}

        <div class="detail-section">
            <div class="detail-section-label cancel-section-header" onclick="var bd=this.nextElementSibling;bd.classList.toggle('cancel-collapsed');this.querySelector('.cancel-chevron').classList.toggle('cancel-chevron-open')">
                Cancellation
                <span class="cancel-chevron">▾</span>
            </div>
            <div class="cancel-body cancel-collapsed">
                ${renderCancellationHtml(b)}
            </div>
        </div>

        ${isPending && !isAccepted && b.isRover ? `
        <div class="detail-actions">
            <button class="admin-btn-primary" onclick="AdminBookings.markRoverConfirmed('${b.id}')">
                ✓ Confirm Booking
            </button>
            <button class="admin-btn-danger" onclick="AdminBookings.rejectBooking('${b.id}')">
                ✕ Decline
            </button>
        </div>` : ''}
        ${isPending && !isAccepted && !b.isRover ? `
        <div class="detail-actions">
            <button class="admin-btn-primary" onclick="AdminBookings.acceptBooking('${b.id}','${escHtml(b.clientName||'')}',${b.total||0})">
                ✓ Accept Booking
            </button>
            <button class="admin-btn-danger" onclick="AdminBookings.rejectBooking('${b.id}')">
                ✕ Decline
            </button>
        </div>` : ''}
        ${isAccepted ? `
        <div class="detail-actions">
            ${!b.isRover ? `<div class="deposit-action-wrap">
                <div class="deposit-action-label">Record deposit payment:</div>
                <div class="deposit-method-row">
                    <button class="dep-method-pill active" data-val="Zelle" onclick="AdminBookings.selectDepositMethod(this)">Zelle</button>
                    <button class="dep-method-pill" data-val="Cash" onclick="AdminBookings.selectDepositMethod(this)">Cash</button>
                    <button class="dep-method-pill" data-val="Venmo" onclick="AdminBookings.selectDepositMethod(this)">Venmo</button>
                    <button class="dep-method-pill" data-val="Other" onclick="AdminBookings.selectDepositMethod(this)">Other</button>
                    <input type="text" id="depositMethodOther" class="deposit-other-input" placeholder="Method name" style="display:none">
                </div>
                <div class="deposit-action-row">
                    <input type="date" id="depositDateInput" value="${todayISO}">
                    <input type="number" id="depositAmountInput" class="deposit-amount-input" placeholder="$ Amount" step="0.01" min="0">
                    <button class="admin-btn-deposit" onclick="AdminBookings.markDepositReceived('${b.id}')">
                        ✓ Deposit Received
                    </button>
                </div>
            </div>` : ''}
            ${b.isRover ? `<button class="admin-btn-primary" onclick="AdminBookings.markRoverConfirmed('${b.id}')">✓ Confirm Booking</button>` : ''}
            <button class="admin-btn-danger" onclick="AdminBookings.rejectBooking('${b.id}')">✕ Decline</button>
        </div>` : ''}
        ${isDepositReceived ? `
        <div class="detail-actions">
            ${paymentRecordsHtml(b)}
            ${!b.isRover ? `<div class="deposit-action-wrap">
                <div class="deposit-action-label">Record final payment:</div>
                <div class="deposit-method-row">
                    <button class="fin-method-pill active" data-val="Zelle" onclick="AdminBookings.selectFinalMethod(this)">Zelle</button>
                    <button class="fin-method-pill" data-val="Cash" onclick="AdminBookings.selectFinalMethod(this)">Cash</button>
                    <button class="fin-method-pill" data-val="Venmo" onclick="AdminBookings.selectFinalMethod(this)">Venmo</button>
                    <button class="fin-method-pill" data-val="Other" onclick="AdminBookings.selectFinalMethod(this)">Other</button>
                    <input type="text" id="finalPayMethodOther" class="deposit-other-input" placeholder="Method name" style="display:none">
                </div>
                <div class="deposit-action-row">
                    <input type="date" id="finalPayDateInput" value="${todayISO}">
                    <input type="number" id="finalPayAmountInput" class="deposit-amount-input" placeholder="$ Amount" step="0.01" min="0">
                    <button class="admin-btn-paid" onclick="AdminBookings.markPaidInFull('${b.id}')">
                        💚 Paid in Full
                    </button>
                </div>
            </div>` : ''}
            <button class="admin-btn-in-service" onclick="AdminBookings.markInService('${b.id}')">▶ Mark In Service</button>
            <button class="admin-btn-secondary" onclick="AdminBookings.markCompleted('${b.id}')">Mark Completed</button>
            <button class="admin-btn-danger" onclick="AdminBookings.rejectBooking('${b.id}')">✕ Decline</button>
        </div>` : ''}
        ${isPaid ? `
        <div class="detail-actions">
            ${paymentRecordsHtml(b)}
            <div class="paid-full-notice">💚 Paid in Full</div>
            <button class="admin-btn-in-service" onclick="AdminBookings.markInService('${b.id}')">▶ Mark In Service</button>
            <button class="admin-btn-secondary" onclick="AdminBookings.markCompleted('${b.id}')">Mark Completed</button>
        </div>` : ''}
        ${isInService ? `
        <div class="detail-actions">
            ${paymentRecordsHtml(b)}
            <div class="paid-full-notice" style="color:#8e44ad">⚡ In Service</div>
            <button class="admin-btn-secondary" onclick="AdminBookings.markCompleted('${b.id}')">✓ Mark Completed</button>
        </div>` : ''}
        ${isCompleted ? `
        <div class="detail-actions">
            ${paymentRecordsHtml(b)}
            <div class="paid-full-notice" style="color:#2d6a4f">✓ Completed</div>
        </div>` : ''}

        <div class="detail-section">
            <div class="detail-section-label">Messages</div>
            <div class="messages-thread" id="adminMessagesThread"></div>
            <div class="message-input-wrap">
                <input type="text" class="message-input" id="adminMessageInput" placeholder="Message to client..." onkeydown="if(event.key==='Enter')AdminBookings.sendAdminMessage()">
                <button class="message-send-btn" onclick="AdminBookings.sendAdminMessage()">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
                </button>
            </div>
        </div>
    `;
}

function refreshDetailStatus(status) {
    const badge = document.getElementById('detailStatusBadge');
    if (badge) {
        badge.className = `status-badge ${STATUS_COLORS[status] || 'status-pending'}`;
        badge.textContent = STATUS_LABELS[status] || status;
    }
}

// ─── ACTIONS ─────────────────────────────────────────────
async function acceptBooking(bookingId, clientName, total) {
    if (!confirm(`Accept booking for ${clientName}?\nStatus will stay Pending until deposit is received.`)) return;
    await updateDoc(doc(db, 'bookings', bookingId), { adminAccepted: true });
}

async function rejectBooking(bookingId) {
    if (!confirm('Decline this booking?')) return;
    await updateDoc(doc(db, 'bookings', bookingId), { status: 'rejected' });
    await addDoc(collection(db, 'bookings', bookingId, 'messages'), {
        sender:     'owner',
        senderName: 'Wylie',
        text: "Thank you for reaching out! Unfortunately I'm unable to accommodate your request at this time. Please feel free to submit another request for different dates.",
        createdAt:  serverTimestamp()
    });
}

async function markCompleted(bookingId) {
    if (!confirm('Mark this booking as completed?')) return;
    await updateDoc(doc(db, 'bookings', bookingId), { status: 'completed' });
}

function selectDepositMethod(btn) {
    btn.closest('.deposit-method-row').querySelectorAll('.dep-method-pill').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    const other = document.getElementById('depositMethodOther');
    if (other) other.style.display = btn.dataset.val === 'Other' ? '' : 'none';
}

async function markDepositReceived(bookingId) {
    const dateInput  = document.getElementById('depositDateInput');
    const amtInput   = document.getElementById('depositAmountInput');
    const methodPill = document.querySelector('.dep-method-pill.active');
    const methodVal  = methodPill?.dataset.val || 'Zelle';
    const depositMethod = methodVal === 'Other'
        ? (document.getElementById('depositMethodOther')?.value.trim() || 'Other')
        : methodVal;
    const depositDate   = dateInput ? dateInput.value : new Date().toISOString().slice(0, 10);
    const depositAmount = amtInput && amtInput.value !== '' ? parseFloat(amtInput.value) : null;
    if (!confirm(`Mark deposit received via ${depositMethod}${depositAmount != null ? ' ($' + depositAmount + ')' : ''} on ${depositDate}?`)) return;
    const data = { status: 'deposit_received', depositDate, depositMethod };
    if (depositAmount != null) data.depositAmount = depositAmount;
    await updateDoc(doc(db, 'bookings', bookingId), data);
}

function selectFinalMethod(btn) {
    btn.closest('.deposit-method-row').querySelectorAll('.fin-method-pill').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    const other = document.getElementById('finalPayMethodOther');
    if (other) other.style.display = btn.dataset.val === 'Other' ? '' : 'none';
}

async function markPaidInFull(bookingId) {
    const dateInput  = document.getElementById('finalPayDateInput');
    const amtInput   = document.getElementById('finalPayAmountInput');
    const methodPill = document.querySelector('.fin-method-pill.active');
    const methodVal  = methodPill?.dataset.val || 'Zelle';
    const finalPaymentMethod = methodVal === 'Other'
        ? (document.getElementById('finalPayMethodOther')?.value.trim() || 'Other')
        : methodVal;
    const finalPaymentDate   = dateInput ? dateInput.value : new Date().toISOString().slice(0, 10);
    const finalPaymentAmount = amtInput && amtInput.value !== '' ? parseFloat(amtInput.value) : null;
    if (!confirm(`Mark paid in full via ${finalPaymentMethod}${finalPaymentAmount != null ? ' ($' + finalPaymentAmount + ')' : ''} on ${finalPaymentDate}?`)) return;
    const data = { status: 'paid', finalPaymentDate, finalPaymentMethod };
    if (finalPaymentAmount != null) data.finalPaymentAmount = finalPaymentAmount;
    await updateDoc(doc(db, 'bookings', bookingId), data);
}

async function markInService(bookingId) {
    if (!confirm('Mark this booking as In Service?')) return;
    await updateDoc(doc(db, 'bookings', bookingId), { status: 'in_service' });
}

async function markRoverConfirmed(bookingId) {
    if (!confirm('Confirm this Rover booking?')) return;
    await updateDoc(doc(db, 'bookings', bookingId), { status: 'paid' });
}

// Groups a booking's visits by (effective service, effective holiday-ness), honoring
// any per-date admin override in b.dateOverrides[iso] = { service?, regularRate? }.
// With no overrides this always reduces to exactly one group — the booking's own
// service and its single isHolidayBooking(...) flag — matching the original
// all-visits-share-one-rate pricing behavior exactly.
function _getDateCharges(b) {
    const bookingDates = b.dates || Object.keys(b.dateTimes || {});
    const bookingIsHoliday = isHolidayBooking(bookingDates);
    const overrides = b.dateOverrides || {};
    const defaultService = b.service || 'Drop-In Visit';
    const durationStr = String(b.duration || '30');
    const isCombo = durationStr.includes('&') || durationStr.toLowerCase().includes('combo');
    const is60 = !isCombo && parseInt(durationStr) === 60;

    const groupMap = new Map();
    const addToGroup = (service, isHoliday, n30, n60) => {
        const key = service + '|' + isHoliday;
        if (!groupMap.has(key)) groupMap.set(key, { service, isHoliday, num30: 0, num60: 0 });
        const g = groupMap.get(key);
        g.num30 += n30; g.num60 += n60;
    };

    if (b.dateTimes && Object.keys(b.dateTimes).length > 0) {
        Object.keys(b.dateTimes).sort().forEach(iso => {
            const slots = (b.dateTimes[iso] || []).filter(Boolean);
            const visitCount = Math.max(1, slots.length);
            const ov = overrides[iso] || {};
            const service = ov.service || defaultService;
            const isHoliday = bookingIsHoliday && !ov.regularRate;
            if (isCombo) {
                const n60 = slots.filter(s => /\|60$/.test(s)).length;
                addToGroup(service, isHoliday, visitCount - n60, n60);
            } else {
                addToGroup(service, isHoliday, is60 ? 0 : visitCount, is60 ? visitCount : 0);
            }
        });
    } else {
        // Legacy dates[]/times[] or datesText-only bookings have no per-date structure
        // to override against — keep the original single-group behavior.
        const numVisits = getNumVisitsFromBooking(b);
        const { num30, num60 } = isCombo ? _getComboSlotCounts(b) : { num30: is60 ? 0 : numVisits, num60: is60 ? numVisits : 0 };
        addToGroup(defaultService, bookingIsHoliday, num30, num60);
    }

    return { groups: [...groupMap.values()], isHoliday: bookingIsHoliday };
}

function calcBaseTotal(b) {
    const pets = b.pets || [];
    if (pets.length === 0) return b.total || 0;
    const numVisits = getNumVisitsFromBooking(b);

    if (b.customBasePrice != null) {
        const service = b.service || 'Drop-In Visit';
        const durationStr = String(b.duration || '30');
        const isCombo = durationStr.includes('&') || durationStr.toLowerCase().includes('combo');
        const p = service === 'Dog Walking' ? PRICING.walking : PRICING.dropin;
        const is60 = !isCombo && parseInt(durationStr) === 60;
        const { num30, num60 } = isCombo ? _getComboSlotCounts(b) : { num30: is60 ? 0 : numVisits, num60: is60 ? numVisits : 0 };
        let total = b.customBasePrice * num30 + (b.customBasePrice + p.addon60) * num60;
        for (let i = 1; i < pets.length; i++) {
            const rate = pets[i].type === 'cat' ? (PRICING.dropin.extraCat || PRICING.dropin.extraDog) : PRICING.dropin.extraDog;
            total += rate * numVisits;
        }
        return total;
    }

    const { groups } = _getDateCharges(b);
    let total = 0;
    pets.forEach((pet, idx) => {
        if (idx === 0) {
            groups.forEach(g => {
                const p = g.service === 'Dog Walking' ? PRICING.walking : PRICING.dropin;
                const rate = g.isHoliday ? p.holiday : ((g.service !== 'Dog Walking' && pet.type === 'cat') ? p.cat : p.base);
                total += rate * g.num30 + (rate + p.addon60) * g.num60;
            });
        } else {
            const rate = pet.type === 'cat' ? (PRICING.dropin.extraCat || PRICING.dropin.extraDog) : PRICING.dropin.extraDog;
            total += rate * numVisits;
        }
    });
    return total;
}

function toggleAdjVisits() {
    const type = document.getElementById('adjType')?.value;
    const wrap = document.getElementById('adjVisitsWrap');
    if (wrap) wrap.style.display = type === 'per_visit' ? 'flex' : 'none';
}

async function addAdjustment(bookingId) {
    const name   = document.getElementById('adjName')?.value.trim();
    const amount = parseFloat(document.getElementById('adjAmount')?.value);
    const type   = document.getElementById('adjType')?.value || 'one_time';
    if (!name)       { alert('Please enter a reason for the adjustment.'); return; }
    if (isNaN(amount)) { alert('Please enter a valid amount (e.g. 5 or -10).'); return; }
    const b = allBookings.find(x => x.id === bookingId);
    if (!b) return;
    const bookingVisits = getNumVisitsFromBooking(b);
    const visitsVal = document.getElementById('adjVisits')?.value;
    const visits = type === 'per_visit' ? (visitsVal ? parseInt(visitsVal) || bookingVisits : bookingVisits) : null;
    const adj = { name, amount, type };
    if (visits !== null) adj.visits = visits;
    const adjustments = [...(b.adjustments || []), adj];
    const adjTotal = adjustments.reduce((s, a) => {
        const v = a.type === 'per_visit' ? (a.visits || getNumVisitsFromBooking(b)) : 1;
        return s + a.amount * v;
    }, 0);
    await updateDoc(doc(db, 'bookings', bookingId), { adjustments, finalTotal: calcBaseTotal(b) + adjTotal });
}

async function removeAdjustment(bookingId, idx) {
    const b = allBookings.find(x => x.id === bookingId);
    if (!b) return;
    const adjustments = (b.adjustments || []).filter((_, i) => i !== idx);
    const bookingVisits = getNumVisitsFromBooking(b);
    const adjTotal = adjustments.reduce((s, a) => {
        const v = a.type === 'per_visit' ? (a.visits || bookingVisits) : 1;
        return s + a.amount * v;
    }, 0);
    await updateDoc(doc(db, 'bookings', bookingId), { adjustments, finalTotal: calcBaseTotal(b) + adjTotal });
}

// ─── PER-VISIT SERVICE/RATE OVERRIDE (bulk edit in detail panel) ────────
function renderDateEditToolbar(b) {
    const isHoliday = isHolidayBooking(b.dates || Object.keys(b.dateTimes || {}));
    return `
        <div class="detail-sched-toolbar">
            <div class="detail-sched-toolbar-selectall">
                <a href="#" onclick="AdminBookings.selectAllDates('${b.id}');return false;">Select all</a>
                · <a href="#" onclick="AdminBookings.selectNoDates('${b.id}');return false;">Select none</a>
            </div>
            <div class="detail-sched-toolbar-row">
                <select id="dateEditService" class="detail-sched-toolbar-select">
                    <option value="">— No change (service) —</option>
                    <option value="Drop-In Visit">Drop-In Visit</option>
                    <option value="Dog Walking">Dog Walking</option>
                </select>
                ${isHoliday ? `
                <select id="dateEditRate" class="detail-sched-toolbar-select">
                    <option value="">— No change (rate) —</option>
                    <option value="holiday">Holiday rate</option>
                    <option value="regular">Regular rate</option>
                </select>` : ''}
                <button type="button" class="admin-btn-primary detail-sched-apply-btn" onclick="AdminBookings.applyDateOverrides('${b.id}')">Apply to selected</button>
            </div>
        </div>`;
}

function toggleDateEditMode(bookingId) {
    dateEditMode = !dateEditMode;
    dateEditSelected = new Set();
    const b = allBookings.find(x => x.id === bookingId);
    const panel = document.getElementById('adminInlineDetail');
    if (b && panel) renderDetail(b, panel);
}

function toggleDateSelect(iso, checked) {
    if (checked) dateEditSelected.add(iso); else dateEditSelected.delete(iso);
}

function selectAllDates(bookingId) {
    const b = allBookings.find(x => x.id === bookingId);
    if (!b?.dateTimes) return;
    dateEditSelected = new Set(Object.keys(b.dateTimes));
    const panel = document.getElementById('adminInlineDetail');
    if (panel) renderDetail(b, panel);
}

function selectNoDates(bookingId) {
    dateEditSelected = new Set();
    const b = allBookings.find(x => x.id === bookingId);
    const panel = document.getElementById('adminInlineDetail');
    if (b && panel) renderDetail(b, panel);
}

async function applyDateOverrides(bookingId) {
    const b = allBookings.find(x => x.id === bookingId);
    if (!b) return;
    if (dateEditSelected.size === 0) { alert('Please select at least one visit first.'); return; }
    const serviceVal = document.getElementById('dateEditService')?.value || '';
    const rateVal = document.getElementById('dateEditRate')?.value || '';
    if (!serviceVal && !rateVal) { alert('Choose a service and/or rate to apply.'); return; }
    const defaultService = b.service || 'Drop-In Visit';
    const dateOverrides = { ...(b.dateOverrides || {}) };
    dateEditSelected.forEach(iso => {
        const entry = { ...(dateOverrides[iso] || {}) };
        if (serviceVal) {
            if (serviceVal === defaultService) delete entry.service;
            else entry.service = serviceVal;
        }
        if (rateVal) {
            if (rateVal === 'regular') entry.regularRate = true;
            else delete entry.regularRate;
        }
        if (Object.keys(entry).length === 0) delete dateOverrides[iso];
        else dateOverrides[iso] = entry;
    });
    const updated = { ...b, dateOverrides };
    const adjustments = b.adjustments || [];
    const adjTotal = adjustments.reduce((s, a) => {
        const v = a.type === 'per_visit' ? (a.visits || getNumVisitsFromBooking(b)) : 1;
        return s + a.amount * v;
    }, 0);
    await updateDoc(doc(db, 'bookings', bookingId), { dateOverrides, finalTotal: calcBaseTotal(updated) + adjTotal });
}

function renderAdjustmentsHtml(b) {
    const adjs = b.adjustments || [];
    const numVisits = getNumVisitsFromBooking(b);
    if (adjs.length === 0) return '<p class="adj-empty">No adjustments yet.</p>';
    return adjs.map((a, idx) => {
        const v = a.type === 'per_visit' ? (a.visits || numVisits) : 1;
        const adjAmt = a.amount * v;
        const displayAmt = adjAmt >= 0 ? `+$${adjAmt}` : `-$${Math.abs(adjAmt)}`;
        return `<div class="detail-adj-item">
            <div>
                <div class="detail-charge-label">${escHtml(a.name)}</div>
                <div class="detail-charge-sub">${a.type === 'per_visit' ? `$${a.amount} × ${v} visit${v !== 1 ? 's' : ''}` : 'One-time'}</div>
            </div>
            <div class="adj-right">
                <span class="${adjAmt >= 0 ? 'adj-charge' : 'adj-discount'}">${displayAmt}</span>
                <button class="adj-remove-btn" onclick="AdminBookings.removeAdjustment('${b.id}', ${idx})">×</button>
            </div>
        </div>`;
    }).join('');
}

async function deleteBooking(bookingId, clientName) {
    if (!confirm(`Move booking for ${clientName} to Deleted?`)) return;
    await updateDoc(doc(db, 'bookings', bookingId), { status: 'deleted' });
    closeDetail();
}

async function permanentlyDeleteBooking(bookingId, clientName) {
    if (!confirm(`Permanently delete booking for ${clientName}?\n\nThis cannot be undone.`)) return;
    await deleteDoc(doc(db, 'bookings', bookingId));
    closeDetail();
}

// ─── MESSAGES ─────────────────────────────────────────────
function loadAdminMessages(bookingId) {
    if (messagesUnsub) messagesUnsub();
    const msgQ = query(collection(db, 'bookings', bookingId, 'messages'), orderBy('createdAt', 'asc'));
    messagesUnsub = onSnapshot(msgQ, snap => {
        const msgs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        renderAdminMessages(msgs);
    });
}

function renderAdminMessages(messages) {
    const thread = document.getElementById('adminMessagesThread');
    if (!thread) return;
    if (messages.length === 0) {
        thread.innerHTML = '<p class="msg-empty">No messages yet.</p>';
        return;
    }
    thread.innerHTML = '';
    messages.forEach(msg => {
        const isOwn = msg.sender === 'owner';
        const time  = msg.createdAt?.toDate
            ? msg.createdAt.toDate().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
            : '';
        const div = document.createElement('div');
        div.className = 'msg-bubble-wrap' + (isOwn ? ' msg-own' : '');
        div.innerHTML = `
            <div class="msg-bubble">${escHtml(msg.text)}</div>
            <div class="msg-meta">${isOwn ? 'You' : escHtml(msg.senderName || 'Client')} · ${time}</div>
        `;
        thread.appendChild(div);
    });
    thread.scrollTop = thread.scrollHeight;
}

async function sendAdminMessage() {
    if (!activeBookingId) return;
    const input = document.getElementById('adminMessageInput');
    const text  = input.value.trim();
    if (!text) return;
    input.value = '';
    await addDoc(collection(db, 'bookings', activeBookingId, 'messages'), {
        sender:     'owner',
        senderName: 'Wylie',
        text,
        createdAt:  serverTimestamp()
    });
}

// ─── CANCELLATION ────────────────────────────────────────
function renderCancellationHtml(b) {
    const c   = b.cancellation || {};
    const tot = parseFloat(b.finalTotal || b.total || 0);
    const savedVisits = c.cancelledVisits ?? '';
    const savedPPV    = c.pricePerVisit   ?? '';
    const savedOption = c.refundOption    || 'full';
    const savedTip    = c.convertToTip    || false;
    const hasSaved    = c.cancelledVisits != null;
    const cv = hasSaved ? (c.cancelledVisits * c.pricePerVisit) : 0;
    const rbFromCv = (opt) => opt === 'full' ? cv : opt === 'deposit' ? cv * 0.5 : cv * 0.25;
    const refundBase = hasSaved ? rbFromCv(savedOption) : 0;
    const dispRefund = hasSaved ? (savedTip ? '0.00' : refundBase.toFixed(2)) : '—';
    const dispTip    = hasSaved ? (savedTip ? refundBase.toFixed(2) : '0.00') : '—';
    const labels = { full: 'Full Refund', deposit: 'Deposit Refund', half_deposit: 'Half Deposit Refund' };

    return `
        <div class="cancel-input-row">
            <div class="cancel-field">
                <label class="cancel-label">Cancelled Visits</label>
                <input type="number" id="cancelVisits" class="cancel-input" value="${savedVisits}" min="0" placeholder="0" oninput="calcCancellation()">
            </div>
            <div class="cancel-field">
                <label class="cancel-label">Price Per Visit ($)</label>
                <input type="number" id="cancelPPV" class="cancel-input" value="${savedPPV}" min="0" step="0.01" placeholder="0.00" oninput="calcCancellation()">
            </div>
        </div>
        <div class="cancel-calc-row">
            <span class="cancel-calc-label">Cancelled Value:</span>
            <span class="cancel-calc-val">$<span id="cancelledValueNum">${hasSaved ? cv.toFixed(2) : '0.00'}</span></span>
        </div>
        <div class="cancel-refund-options">
            <div class="cancel-label" style="margin-bottom:6px">Refund Option</div>
            <label class="cancel-radio-row">
                <input type="radio" name="cancelRefund" value="full" ${savedOption === 'full' ? 'checked' : ''} onchange="calcCancellation()">
                <span>Full Refund <span class="cancel-pct">(100% · $<span id="cancelAmtFull">${hasSaved ? cv.toFixed(2) : '0.00'}</span>)</span></span>
            </label>
            <label class="cancel-radio-row">
                <input type="radio" name="cancelRefund" value="deposit" ${savedOption === 'deposit' ? 'checked' : ''} onchange="calcCancellation()">
                <span>Deposit Refund <span class="cancel-pct">(50% · $<span id="cancelAmtDeposit">${hasSaved ? (cv * 0.5).toFixed(2) : '0.00'}</span>)</span></span>
            </label>
            <label class="cancel-radio-row">
                <input type="radio" name="cancelRefund" value="half_deposit" ${savedOption === 'half_deposit' ? 'checked' : ''} onchange="calcCancellation()">
                <span>Half Deposit Refund <span class="cancel-pct">(25% · $<span id="cancelAmtHalf">${hasSaved ? (cv * 0.25).toFixed(2) : '0.00'}</span>)</span></span>
            </label>
        </div>
        <label class="cancel-tip-row">
            <input type="checkbox" id="cancelConvertTip" ${savedTip ? 'checked' : ''} onchange="calcCancellation()">
            <span>Convert Refund to Tip</span>
        </label>
        <div class="cancel-summary">
            <div class="cancel-summary-row"><span>Cancelled Visits</span><span id="sumVisits">${hasSaved ? c.cancelledVisits : '—'}</span></div>
            <div class="cancel-summary-row"><span>Price Per Visit</span><span id="sumPPV">${hasSaved ? '$' + parseFloat(c.pricePerVisit).toFixed(2) : '—'}</span></div>
            <div class="cancel-summary-row"><span>Cancelled Value</span><span id="sumCancelledValue">${hasSaved ? '$' + cv.toFixed(2) : '—'}</span></div>
            <div class="cancel-summary-row"><span>Refund Option</span><span id="sumRefundOption">${labels[savedOption]}</span></div>
            <div class="cancel-summary-row cancel-summary-total"><span>Refund Amount</span><span id="sumRefundAmount">${hasSaved ? '$' + dispRefund : '—'}</span></div>
            <div class="cancel-summary-row cancel-summary-total"><span>Tip Amount</span><span id="sumTipAmount">${hasSaved ? '$' + dispTip : '—'}</span></div>
        </div>
        <div style="display:flex;gap:8px;margin-top:14px">
            <button class="adj-add-btn" onclick="saveCancellation('${b.id}')">Save</button>
            ${hasSaved ? `<button class="cancel-clear-btn" onclick="clearCancellation('${b.id}')">Clear</button>` : ''}
        </div>`;
}

window.calcCancellation = function() {
    const visits = parseFloat(document.getElementById('cancelVisits')?.value) || 0;
    const ppv    = parseFloat(document.getElementById('cancelPPV')?.value)    || 0;
    const cv     = visits * ppv;
    const set    = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
    set('cancelledValueNum', cv.toFixed(2));
    // Update refund option labels
    set('cancelAmtFull',    cv.toFixed(2));
    set('cancelAmtDeposit', (cv * 0.5).toFixed(2));
    set('cancelAmtHalf',    (cv * 0.25).toFixed(2));
    const option = document.querySelector('input[name="cancelRefund"]:checked')?.value || 'full';
    const toTip  = document.getElementById('cancelConvertTip')?.checked || false;
    const rb     = option === 'full' ? cv : option === 'deposit' ? cv * 0.5 : cv * 0.25;
    const labels = { full: 'Full Refund', deposit: 'Deposit Refund', half_deposit: 'Half Deposit Refund' };
    set('sumVisits',         visits || '—');
    set('sumPPV',            ppv    ? '$' + ppv.toFixed(2) : '—');
    set('sumCancelledValue', cv     ? '$' + cv.toFixed(2)  : '—');
    set('sumRefundOption',   labels[option]);
    set('sumRefundAmount',   '$' + (toTip ? 0 : rb).toFixed(2));
    set('sumTipAmount',      '$' + (toTip ? rb : 0).toFixed(2));
};

window.saveCancellation = async function(bookingId) {
    const visits = parseFloat(document.getElementById('cancelVisits')?.value) || 0;
    const ppv    = parseFloat(document.getElementById('cancelPPV')?.value)    || 0;
    const cv     = visits * ppv;
    const option = document.querySelector('input[name="cancelRefund"]:checked')?.value || 'full';
    const toTip  = document.getElementById('cancelConvertTip')?.checked || false;
    const rb     = option === 'full' ? cv : option === 'deposit' ? cv * 0.5 : cv * 0.25;
    const cancellation = {
        cancelledVisits: visits,
        pricePerVisit:   ppv,
        cancelledValue:  cv,
        refundOption:    option,
        convertToTip:    toTip,
        refundAmount:    toTip ? 0 : rb,
        tipAmount:       toTip ? rb : 0,
        savedAt:         new Date().toISOString()
    };
    try {
        await updateDoc(doc(db, 'bookings', bookingId), { cancellation });
    } catch(e) {
        alert('Save failed: ' + e.message);
    }
};

window.clearCancellation = async function(bookingId) {
    if (!confirm('Clear this cancellation record?')) return;
    try {
        await updateDoc(doc(db, 'bookings', bookingId), { cancellation: null });
    } catch(e) {
        alert('Clear failed: ' + e.message);
    }
};

// ─── HELPERS ─────────────────────────────────────────────
function escHtml(s) {
    return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ─── EXPORT IMAGE ─────────────────────────────────────────
async function exportImage(bookingId) {
    const target = document.getElementById('detail-export-content');
    if (!target || typeof html2canvas === 'undefined') {
        alert('Export not available.'); return;
    }
    const btn = document.querySelector('.detail-export-btn');
    const svgIcon = btn?.innerHTML;
    if (btn) { btn.textContent = '…'; btn.disabled = true; }

    const hideEls = target.querySelectorAll('.status-badge, .pet-save-chk, .detail-pet-meta, .no-export');
    hideEls.forEach(el => { el.style.display = 'none'; });

    const EXPORT_WIDTH = 640;
    const prevWidth    = target.style.width;
    const prevMaxWidth = target.style.maxWidth;
    target.style.width    = EXPORT_WIDTH + 'px';
    target.style.maxWidth = EXPORT_WIDTH + 'px';

    try {
        const canvas = await html2canvas(target, {
            backgroundColor: '#fffaf7',
            scale: 2,
            width: EXPORT_WIDTH,
            windowWidth: 1200,
            useCORS: true,
            logging: false
        });

        const b = allBookings.find(x => x.id === bookingId);
        const name = (b?.clientName || 'booking').replace(/\s+/g, '-').toLowerCase();
        const filename = `${name}-${new Date().toISOString().slice(0,10)}.png`;
        const dataUrl = canvas.toDataURL('image/png');

        // Try Web Share API with file (iOS 15+ / Android)
        const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
        const file = new File([blob], filename, { type: 'image/png' });
        if (navigator.canShare?.({ files: [file] })) {
            try {
                await navigator.share({ files: [file], title: filename });
                return;
            } catch(e) {
                if (e.name === 'AbortError') return;
                // share failed — fall through to next method
            }
        }

        // iOS fallback: show image in inline modal, user long-presses to save
        if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) {
            const overlay = document.createElement('div');
            overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.85);z-index:9999;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:20px;gap:16px';
            overlay.innerHTML =
                `<p style="color:#fff;font-size:14px;text-align:center;margin:0">长按图片 → 存储到照片</p>` +
                `<img src="${dataUrl}" style="max-width:100%;max-height:75vh;border-radius:8px;display:block">` +
                `<button style="background:#fff;border:none;border-radius:10px;padding:10px 28px;font-size:15px;font-weight:600;cursor:pointer" onclick="this.closest('div').remove()">关闭</button>`;
            document.body.appendChild(overlay);
            return;
        }

        // Desktop: download
        const link = document.createElement('a');
        link.download = filename;
        link.href = dataUrl;
        link.click();

    } catch(e) {
        if (e.name !== 'AbortError') alert('Export failed: ' + e.message);
    } finally {
        target.style.width    = prevWidth;
        target.style.maxWidth = prevMaxWidth;
        hideEls.forEach(el => { el.style.display = ''; });
        if (btn) { btn.disabled = false; btn.innerHTML = svgIcon; }
    }
}

// ─── COPY PAYMENT MESSAGE ────────────────────────────────
function copyPaymentMessage(bookingId) {
    const b = allBookings.find(x => x.id === bookingId);
    if (!b) return;

    const dates = b.dateTimes ? Object.keys(b.dateTimes).sort() : (b.dates || []).slice().sort();
    const fmtMD = iso => new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
    let dateRange = dates.length === 0 ? 'TBD'
        : dates.length === 1 ? fmtMD(dates[0])
        : `${fmtMD(dates[0])} - ${fmtMD(dates[dates.length - 1])}`;

    const total = b.finalTotal != null ? b.finalTotal : (calcBaseTotal(b) || b.total || 0);
    const deposit = total / 2;
    const fmt$ = n => Number.isInteger(n) ? String(n) : n.toFixed(2);

    const msg =
`📆: ${dateRange}
Total: $${fmt$(total)}💕

Half of it for deposit to keep the timing spots ($${fmt$(deposit)})
(You can pay half or full. If you pay half first, the other half just before the booking starts is fine!💕🥰）

This is my Zelle account:
wyliesfurryfriendsllc@gmail.com`;

    navigator.clipboard.writeText(msg).then(() => {
        const btn = document.querySelector('.detail-payment-copy-btn');
        if (!btn) return;
        btn.style.color = '#2d6a2d';
        btn.style.borderColor = '#2d6a2d';
        setTimeout(() => { btn.style.color = ''; btn.style.borderColor = ''; }, 1500);
    });
}

// ─── EDIT DATES MODAL ────────────────────────────────────
function openEditDatesModal(bookingId) {
    const b = allBookings.find(x => x.id === bookingId);
    if (!b) return;

    const dateTimes = b.dateTimes ? JSON.parse(JSON.stringify(b.dateTimes)) : {};
    if (!Object.keys(dateTimes).length && b.dates) {
        b.dates.forEach(iso => { dateTimes[iso] = b.times ? [...b.times] : []; });
    }

    const existing = document.getElementById('editDatesOverlay');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'editDatesOverlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center';

    const sortedDates = Object.keys(dateTimes).sort();
    overlay.innerHTML = `
        <div style="background:#fffaf7;border-radius:16px;padding:32px;width:90%;max-width:540px;max-height:80vh;overflow-y:auto">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px">
                <h3 style="margin:0;font-size:18px;color:#3d2b1f">Edit Service Dates</h3>
                <button onclick="document.getElementById('editDatesOverlay').remove()" style="background:none;border:none;font-size:24px;cursor:pointer;color:#888;line-height:1">×</button>
            </div>
            <p style="font-size:12px;color:#888;margin:0 0 12px">Times format: HH:MM or HH:MM~HH:MM. Comma-separate multiple times per day.</p>
            <div id="edDatesList">
                ${sortedDates.map(iso => edBuildDateRow(iso, dateTimes[iso])).join('')}
            </div>
            <div style="margin-top:16px;padding-top:16px;border-top:1px solid #ede0d4">
                <div style="display:flex;gap:8px;align-items:center">
                    <input type="date" id="edNewDateInput" style="flex:1;padding:8px 12px;border:1px solid #ddd;border-radius:8px;font-size:14px">
                    <button onclick="edAddDate()" style="padding:8px 16px;background:#c8905c;color:#fff;border:none;border-radius:8px;cursor:pointer;font-size:14px;white-space:nowrap">+ Add Date</button>
                </div>
            </div>
            <div id="edError" style="color:#e53e3e;font-size:13px;margin-top:8px;display:none"></div>
            <div style="display:flex;gap:12px;margin-top:24px;justify-content:flex-end">
                <button onclick="document.getElementById('editDatesOverlay').remove()" style="padding:10px 20px;border:1px solid #ddd;background:#fff;border-radius:8px;cursor:pointer;font-size:14px">Cancel</button>
                <button id="edSaveBtn" onclick="edSaveDates('${bookingId}')" style="padding:10px 20px;background:#2d6a4f;color:#fff;border:none;border-radius:8px;cursor:pointer;font-size:14px">Save Changes</button>
            </div>
        </div>`;

    document.body.appendChild(overlay);
}

function edBuildDateRow(iso, slots) {
    const d = new Date(iso + 'T12:00:00');
    const label = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    const slotsStr = (slots || []).join(', ');
    return `<div class="ed-date-row" data-iso="${iso}" style="display:flex;align-items:flex-start;gap:8px;padding:10px 0;border-bottom:1px solid #f0e8e0">
        <div style="flex:1">
            <div style="font-weight:600;font-size:14px;color:#3d2b1f;margin-bottom:4px">${escHtml(label)}</div>
            <input class="ed-slots-input" type="text" value="${escHtml(slotsStr)}" placeholder="e.g. 08:00~09:00, 14:00~15:00" style="width:100%;padding:6px 10px;border:1px solid #ddd;border-radius:6px;font-size:13px;box-sizing:border-box">
        </div>
        <button onclick="this.closest('.ed-date-row').remove()" style="background:none;border:none;color:#e53e3e;font-size:20px;cursor:pointer;padding:2px 4px;margin-top:2px;line-height:1">×</button>
    </div>`;
}

window.edAddDate = function() {
    const input = document.getElementById('edNewDateInput');
    const iso = input.value;
    if (!iso) { alert('Please select a date.'); return; }
    if (document.querySelector(`.ed-date-row[data-iso="${iso}"]`)) { alert('That date is already in the list.'); return; }
    document.getElementById('edDatesList').insertAdjacentHTML('beforeend', edBuildDateRow(iso, []));
    input.value = '';
};

window.edSaveDates = async function(bookingId) {
    const btn = document.getElementById('edSaveBtn');
    const errEl = document.getElementById('edError');
    errEl.style.display = 'none';
    btn.textContent = 'Saving…'; btn.disabled = true;
    const rows = document.querySelectorAll('.ed-date-row');
    const dateTimes = {};
    rows.forEach(row => {
        const iso = row.dataset.iso;
        const raw = row.querySelector('.ed-slots-input').value.trim();
        dateTimes[iso] = raw ? raw.split(',').map(s => s.trim()).filter(Boolean) : [];
    });
    try {
        const b = allBookings.find(x => x.id === bookingId);
        const updatedB = b ? { ...b, dateTimes } : { dateTimes };
        const newTotal = b ? calcBaseTotal(updatedB) : null;
        const updateData = newTotal != null ? { dateTimes, total: newTotal } : { dateTimes };
        await updateDoc(doc(db, 'bookings', bookingId), updateData);
        document.getElementById('editDatesOverlay').remove();
    } catch(e) {
        errEl.textContent = 'Save failed: ' + e.message;
        errEl.style.display = '';
        btn.textContent = 'Save Changes'; btn.disabled = false;
    }
};

// ─── EDIT PAYMENT RECORDS ────────────────────────────────
function openEditPaymentModal(bookingId, type) {
    const b = allBookings.find(x => x.id === bookingId);
    if (!b) return;

    const isDeposit = type === 'deposit';
    const title   = isDeposit ? 'Edit Deposit Record' : 'Edit Final Payment';
    const dateVal  = isDeposit ? (b.depositDate || '') : (b.finalPaymentDate || '');
    const amtVal   = isDeposit ? (b.depositAmount ?? '') : (b.finalPaymentAmount ?? '');
    const saveKey  = isDeposit ? 'epSaveDeposit' : 'epSaveFinal';

    const existing = document.getElementById('editPaymentOverlay');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'editPaymentOverlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center';
    overlay.innerHTML = `
        <div style="background:#fffaf7;border-radius:16px;padding:32px;width:90%;max-width:400px">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px">
                <h3 style="margin:0;font-size:18px;color:#3d2b1f">${title}</h3>
                <button onclick="document.getElementById('editPaymentOverlay').remove()" style="background:none;border:none;font-size:24px;cursor:pointer;color:#888;line-height:1">×</button>
            </div>
            <div style="display:flex;flex-direction:column;gap:12px">
                <div>
                    <label style="display:block;font-size:13px;font-weight:600;color:#666;margin-bottom:4px">Date</label>
                    <input type="date" id="epDateInput" value="${escHtml(dateVal)}" style="width:100%;padding:9px 12px;border:1px solid #ddd;border-radius:8px;font-size:14px;box-sizing:border-box">
                </div>
                <div>
                    <label style="display:block;font-size:13px;font-weight:600;color:#666;margin-bottom:4px">Amount ($)</label>
                    <input type="number" id="epAmountInput" value="${amtVal}" step="0.01" min="0" placeholder="0.00" style="width:100%;padding:9px 12px;border:1px solid #ddd;border-radius:8px;font-size:14px;box-sizing:border-box">
                </div>
            </div>
            <div id="epError" style="color:#e53e3e;font-size:13px;margin-top:8px;display:none"></div>
            <div style="display:flex;gap:12px;margin-top:24px;justify-content:flex-end">
                <button onclick="document.getElementById('editPaymentOverlay').remove()" style="padding:10px 20px;border:1px solid #ddd;background:#fff;border-radius:8px;cursor:pointer;font-size:14px">Cancel</button>
                <button id="${saveKey}" onclick="epSave('${bookingId}','${type}')" style="padding:10px 20px;background:#2d6a4f;color:#fff;border:none;border-radius:8px;cursor:pointer;font-size:14px">Save</button>
            </div>
        </div>`;

    document.body.appendChild(overlay);
}

window.epSave = async function(bookingId, type) {
    const isDeposit = type === 'deposit';
    const btn = document.getElementById(isDeposit ? 'epSaveDeposit' : 'epSaveFinal');
    const errEl = document.getElementById('epError');
    errEl.style.display = 'none';
    const dateVal = document.getElementById('epDateInput').value;
    const amtRaw  = document.getElementById('epAmountInput').value;
    const amount  = amtRaw !== '' ? parseFloat(amtRaw) : null;
    btn.textContent = 'Saving…'; btn.disabled = true;
    try {
        const data = isDeposit
            ? { depositDate: dateVal, ...(amount != null ? { depositAmount: amount } : {}) }
            : { finalPaymentDate: dateVal, ...(amount != null ? { finalPaymentAmount: amount } : {}) };
        await updateDoc(doc(db, 'bookings', bookingId), data);
        document.getElementById('editPaymentOverlay').remove();
    } catch(e) {
        errEl.textContent = 'Save failed: ' + e.message;
        errEl.style.display = '';
        btn.textContent = 'Save'; btn.disabled = false;
    }
};

// ─── RESTORE ──────────────────────────────────────────────
async function restoreBooking(bookingId) {
    await updateDoc(doc(db, 'bookings', bookingId), { status: 'pending' });
    openDetail(bookingId);
}

// ─── ADMIN TIP ────────────────────────────────────────────
async function saveAdminTip(bookingId) {
    const input = document.getElementById(`adminTipInput_${bookingId}`);
    const raw = input?.value;
    if (raw === '' || raw == null) return;
    const val = parseFloat(raw);
    if (isNaN(val) || val < 0) return;
    await updateDoc(doc(db, 'bookings', bookingId), { tip: val });
    openDetail(bookingId);
}

// ─── CLIENT LINKING ───────────────────────────────────────
async function savePetsToClient(bookingId) {
    const b = allBookings.find(x => x.id === bookingId);
    if (!b || !b.clientId) return;

    const bookingPets = b.pets || [];
    const selected = bookingPets.filter((_, i) => {
        const row = document.querySelector(`[data-pet-idx="${i}"][data-selected="true"]`);
        return !!row;
    });
    if (selected.length === 0) { alert('请先选择要保存的宠物。'); return; }

    try {
        const clientSnap = await getDoc(doc(db, 'clients', b.clientId));
        const existing = clientSnap.exists() ? (clientSnap.data().pets || []) : [];
        const existingNames = new Set(existing.map(p => (p.name || '').toLowerCase()));

        const toAdd = selected
            .filter(p => p.name && !existingNames.has(p.name.toLowerCase()))
            .map(p => ({
                name:           p.name           || '',
                type:           p.type           || 'dog',
                photoUrl:       p.photoUrl       || '',
                breed:          p.breed          || '',
                weight:         p.weight         || '',
                sex:            p.gender         || p.sex || '',
                spayedNeutered: p.spayedNeutered || '',
                microchipped:   p.microchipped   || '',
                notes:          p.careNotes      || p.notes || '',
                birthDate:      p.birthDate      || p.birthday || '',
                ageYears:       p.ageYears       || '',
                ageMonths:      p.ageMonths      || '',
            }));

        if (toAdd.length === 0) {
            alert('所选宠物已存在于该客户档案中，无需重复添加。');
            return;
        }

        const merged = [...existing, ...toAdd];
        await updateDoc(doc(db, 'clients', b.clientId), { pets: merged, updatedAt: serverTimestamp() });

        // Sync to users collection if linked (best-effort, may fail due to rules)
        try {
            const userSnap = await getDoc(doc(db, 'users', b.clientId));
            if (userSnap.exists()) {
                const userPets = userSnap.data().pets || [];
                const userNames = new Set(userPets.map(p => (p.name || '').toLowerCase()));
                const userToAdd = toAdd.filter(p => !userNames.has(p.name.toLowerCase()));
                if (userToAdd.length > 0) {
                    await updateDoc(doc(db, 'users', b.clientId), { pets: [...userPets, ...userToAdd] });
                }
            }
        } catch (_) { /* ignore — clients collection already updated */ }

        alert(`✓ 已将 ${toAdd.length} 只宠物添加到 ${b.clientName || '客户'} 的档案。`);
    } catch (e) {
        alert('保存失败：' + e.message);
    }
}

async function addToClients(bookingId) {
    const b = allBookings.find(x => x.id === bookingId);
    if (!b) return;

    // Start with pets from the booking
    let pets = (b.pets || []).map(p => ({
        name: p.name || '', type: p.type || 'dog',
        photoUrl: p.photoUrl || '', breed: p.breed || '',
        gender: p.gender || '', weight: p.weight || '',
        birthDate: p.birthDate || '', spayedNeutered: p.spayedNeutered || '',
        careNotes: p.careNotes || ''
    }));

    // If booking has a linked uid, fetch the user's profile for the most up-to-date pet info
    if (b.clientId) {
        try {
            const userSnap = await getDoc(doc(db, 'users', b.clientId));
            if (userSnap.exists()) {
                const userPets = userSnap.data().pets || [];
                if (userPets.length > 0) pets = userPets;
            }
        } catch(e) { /* ignore — fall back to booking pets */ }
    }

    const data = {
        name: b.clientName || '',
        email: b.clientEmail || '',
        phone: b.clientPhone || '',
        pets,
        source: 'booking',
        updatedAt: serverTimestamp()
    };
    if (b.clientId) {
        data.uid = b.clientId;
        await setDoc(doc(db, 'clients', b.clientId), data, { merge: true });
    } else {
        await addDoc(collection(db, 'clients'), data);
    }
    openDetail(bookingId);
}

async function linkToAccount(bookingId) {
    const sel = document.getElementById(`linkClientSelect_${bookingId}`);
    const clientDocId = sel?.value;
    if (!clientDocId) return;
    await updateDoc(doc(db, 'bookings', bookingId), { clientId: clientDocId });
    openDetail(bookingId);
}

// ─── CLONE BOOKING ────────────────────────────────────────
function openCloneModal(bookingId) {
    const b = allBookings.find(x => x.id === bookingId);
    if (!b) return;

    const existing = document.getElementById('cloneBookingOverlay');
    if (existing) existing.remove();

    // Collect sorted original dates
    const origDates = b.dateTimes
        ? Object.keys(b.dateTimes).sort()
        : (b.dates || []).slice().sort();
    if (!origDates.length) { alert('No dates found on this booking.'); return; }

    const firstIso = origDates[0];
    // Default new start date: next week same weekday
    const firstDate = new Date(firstIso + 'T12:00:00');
    const nextStart = new Date(firstDate);
    nextStart.setDate(nextStart.getDate() + 7);
    const defaultStart = nextStart.toISOString().slice(0, 10);

    const overlay = document.createElement('div');
    overlay.id = 'cloneBookingOverlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center';
    overlay.innerHTML = `
        <div style="background:#fffaf7;border-radius:16px;padding:32px;width:90%;max-width:460px;max-height:80vh;overflow-y:auto">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px">
                <h3 style="margin:0;font-size:18px;color:#3d2b1f">Clone Booking</h3>
                <button onclick="document.getElementById('cloneBookingOverlay').remove()" style="background:none;border:none;font-size:24px;cursor:pointer;color:#888;line-height:1">×</button>
            </div>
            <p style="font-size:13px;color:#7a4a38;margin:0 0 16px">Same service, same times — pick a new start date. All ${origDates.length} day${origDates.length>1?'s':''} will shift by the same number of days.</p>

            <div style="margin-bottom:20px">
                <label style="display:block;font-size:13px;font-weight:600;color:#3d2b1f;margin-bottom:6px">New start date <span style="font-weight:400;color:#7a4a38">(replaces ${fmtDateLabel(firstIso)})</span></label>
                <input type="date" id="cloneStartDate" value="${defaultStart}"
                    oninput="AdminBookings.previewCloneDates('${bookingId}')"
                    style="width:100%;padding:9px 12px;border:1.5px solid #edd5c8;border-radius:10px;font-size:14px;box-sizing:border-box">
            </div>

            <div id="cloneDatePreview" style="margin-bottom:20px"></div>

            <div id="cloneError" style="color:#e53e3e;font-size:13px;margin-bottom:8px;display:none"></div>
            <div style="display:flex;gap:12px;justify-content:flex-end">
                <button onclick="document.getElementById('cloneBookingOverlay').remove()" style="padding:10px 20px;border:1px solid #ddd;background:#fff;border-radius:8px;cursor:pointer;font-size:14px">Cancel</button>
                <button id="cloneSaveBtn" onclick="AdminBookings.saveCloneBooking('${bookingId}')" style="padding:10px 20px;background:#c4788a;color:#fff;border:none;border-radius:8px;cursor:pointer;font-size:14px;font-weight:600">Create Copy</button>
            </div>
        </div>`;
    document.body.appendChild(overlay);
    previewCloneDates(bookingId);
}

function fmtDateLabel(iso) {
    return new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { weekday:'short', month:'short', day:'numeric' });
}

function _shiftedDateTimes(b, offsetDays) {
    const result = {};
    const src = b.dateTimes || {};
    const origDates = Object.keys(src).sort();
    origDates.forEach(iso => {
        const d = new Date(iso + 'T12:00:00');
        d.setDate(d.getDate() + offsetDays);
        const newIso = d.toISOString().slice(0, 10);
        result[newIso] = src[iso] ? [...src[iso]] : [];
    });
    return result;
}

function _cloneOffset(bookingId) {
    const b = allBookings.find(x => x.id === bookingId);
    if (!b) return null;
    const origDates = b.dateTimes ? Object.keys(b.dateTimes).sort() : (b.dates||[]).slice().sort();
    if (!origDates.length) return null;
    const newStartVal = document.getElementById('cloneStartDate')?.value;
    if (!newStartVal) return null;
    const origFirst = new Date(origDates[0] + 'T12:00:00');
    const newFirst  = new Date(newStartVal + 'T12:00:00');
    return Math.round((newFirst - origFirst) / 86400000);
}

function previewCloneDates(bookingId) {
    const b = allBookings.find(x => x.id === bookingId);
    const preview = document.getElementById('cloneDatePreview');
    if (!b || !preview) return;
    const offset = _cloneOffset(bookingId);
    if (offset === null) { preview.innerHTML = ''; return; }

    const newDT = _shiftedDateTimes(b, offset);
    const sorted = Object.keys(newDT).sort();
    const rows = sorted.map(iso => {
        const slots = (newDT[iso] || []).filter(Boolean);
        const timesStr = slots.length ? slots.map(t => fmtSlot(t)).join(' · ') : 'TBD';
        return `<div style="padding:7px 0;border-bottom:1px solid #f0e8e0;font-size:13px">
            <span style="font-weight:600;color:#3d2b1f">${fmtDateLabel(iso)}</span>
            <span style="color:#7a4a38;margin-left:8px">${escHtml(timesStr)}</span>
        </div>`;
    }).join('');
    preview.innerHTML = `<div style="border:1.5px solid #edd5c8;border-radius:10px;padding:12px 14px;background:#fffdf8">
        <div style="font-size:12px;font-weight:700;color:#c4788a;letter-spacing:.05em;margin-bottom:8px">NEW DATES PREVIEW</div>
        ${rows}
    </div>`;
}

async function saveCloneBooking(bookingId) {
    const b = allBookings.find(x => x.id === bookingId);
    const errEl = document.getElementById('cloneError');
    const btn   = document.getElementById('cloneSaveBtn');
    if (!b) return;

    const offset = _cloneOffset(bookingId);
    if (offset === null || offset === 0) {
        errEl.textContent = 'Please pick a different start date.';
        errEl.style.display = '';
        return;
    }
    errEl.style.display = 'none';
    btn.disabled = true; btn.textContent = 'Creating…';

    try {
        const newDT = _shiftedDateTimes(b, offset);
        const sortedDates = Object.keys(newDT).sort();
        let datesText = '';
        sortedDates.forEach(iso => {
            const d = new Date(iso + 'T12:00:00');
            const label = d.toLocaleDateString('en-US', { month:'short', day:'numeric', year:'numeric' });
            const slots = (newDT[iso] || []).filter(Boolean);
            const timesLabel = slots.length ? slots.map(t => {
                const clean = t.replace(/\|\d+$/, '');
                if (clean.includes('~')) { const [s, e] = clean.split('~'); return `${fmt12(s)} – ${fmt12(e)}`; }
                return fmt12(clean);
            }).join(', ') : 'TBD';
            datesText += `  ${label}: ${timesLabel}\n`;
        });

        await addDoc(collection(db, 'bookings'), {
            clientName:  b.clientName  || '',
            clientPhone: b.clientPhone || '',
            clientEmail: b.clientEmail || '',
            clientId:    b.clientId    || null,
            service:     b.service     || 'Drop-In Visit',
            duration:    b.duration    || 30,
            dateTimes:   newDT,
            dates:       sortedDates,
            datesText,
            pets:        b.pets        || [],
            notes:       b.notes       || '',
            total:       b.total       || 0,
            isRover:     false,
            status:      'pending',
            adminAccepted: true,
            source:      'manual',
            ...(b.customBasePrice != null ? { customBasePrice: b.customBasePrice } : {}),
            ...(b.priceBreakdown  != null ? { priceBreakdown:  b.priceBreakdown  } : {}),
            createdAt: serverTimestamp()
        });
        document.getElementById('cloneBookingOverlay').remove();
    } catch(e) {
        errEl.textContent = 'Error: ' + e.message;
        errEl.style.display = '';
        btn.disabled = false; btn.textContent = 'Create Copy';
    }
}

// ─── EXPOSE ───────────────────────────────────────────────
window.AdminBookings = {
    init, setFilter, toggleHideRover, toggleCompletedSort, toggleAllSort, savePetsToClient, editVisitTime,
    atpConfirm, atpClear, atpOnScroll,
    onTvcDragStart, onTvcDragOver, onTvcDragEnter, onTvcDrop, onTvcDragEnd,
    openDetail, closeDetail,
    acceptBooking, rejectBooking, markCompleted,
    selectDepositMethod, selectFinalMethod, markDepositReceived, markPaidInFull, markInService, markRoverConfirmed,
    addAdjustment, removeAdjustment, toggleAdjVisits,
    toggleDateEditMode, toggleDateSelect, selectAllDates, selectNoDates, applyDateOverrides,
    deleteBooking, permanentlyDeleteBooking, sendAdminMessage, exportImage, copyPaymentMessage,
    openEditDatesModal, openEditPaymentModal,
    addToClients, linkToAccount, saveAdminTip,
    restoreBooking, setBookingSearch, filterByClient, clearClientFilter,
    openCloneModal, previewCloneDates, saveCloneBooking
};

window.openEditDatesModal = openEditDatesModal;
