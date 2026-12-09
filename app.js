(function () {
  'use strict';

  var API_URL = (window.APP_CONFIG && window.APP_CONFIG.API_URL) || '';
  var DEMO = /[?&]demo\b/.test(location.search) || !/^https:\/\//.test(API_URL);
  var STORE_KEY = 'nytaarsmenu.votedAs';

  var state = null;       // seneste svar fra API
  var selected = null;    // valgt navn
  var points = {};        // menuId -> point
  var busy = false;
  var email = '';         // valgfri mail til kvittering (gemmes ikke)
  var EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]{2,}$/;

  function emailOk() { return !email.trim() || EMAIL_RE.test(email.trim()); }

  var $ = function (id) { return document.getElementById(id); };
  var app = $('app');

  // ---------- Hjælpere ----------

  function el(tag, attrs, children) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'text') n.textContent = v;
      else if (k === 'class') n.className = v;
      else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
      else if (v === true) n.setAttribute(k, '');
      else n.setAttribute(k, v);
    });
    (children || []).forEach(function (c) {
      if (c === null || c === undefined) return;
      n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return n;
  }

  function render(nodes) {
    app.replaceChildren.apply(app, nodes);
  }

  function safeLink(url) {
    try {
      var u = new URL(url);
      return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : null;
    } catch (e) { return null; }
  }

  function fmtDeadline(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return iso;
    return d.toLocaleString('da-DK', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  }

  function sum(obj) {
    return Object.keys(obj).reduce(function (a, k) { return a + (obj[k] || 0); }, 0);
  }

  // ---------- API ----------

  function apiGet() {
    if (DEMO) return Demo.get();
    return fetch(API_URL + '?action=state', { redirect: 'follow' }).then(unwrap);
  }

  function apiPost(body) {
    if (DEMO) return Demo.post(body);
    // text/plain undgår CORS-preflight, som Apps Script ikke understøtter.
    return fetch(API_URL, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body)
    }).then(unwrap);
  }

  function unwrap(res) {
    if (!res.ok) throw new Error('Serveren svarede ' + res.status);
    return res.json().then(function (j) {
      if (!j.ok) throw new Error(j.error || 'Ukendt fejl');
      return j.data;
    });
  }

  // ---------- Visninger ----------

  function load() {
    return apiGet().then(function (s) {
      state = s;
      route();
    }).catch(function (err) {
      render([el('div', { class: 'card center' }, [
        el('p', { text: 'Kunne ikke hente afstemningen.' }),
        el('p', { class: 'muted', text: err.message }),
        el('button', { class: 'btn', text: 'Prøv igen', onclick: function () { location.reload(); } })
      ])]);
    });
  }

  function header() {
    document.title = state.title + ' – afstemning';
    $('title').textContent = state.title;
    var dl = $('deadline');
    if (state.deadline && !state.closed) {
      dl.hidden = false;
      dl.textContent = '⏳ Deadline: ' + fmtDeadline(state.deadline);
    } else dl.hidden = true;
    var pr = $('progress');
    var total = state.participants.length;
    var done = state.participants.filter(function (p) { return p.voted; }).length;
    pr.hidden = !total;
    pr.textContent = done + ' af ' + total + ' har stemt';
    $('adminAction').textContent = state.closed ? 'Genåbn afstemningen' : 'Luk afstemningen';
  }

  function route() {
    header();
    if (state.closed) return renderResults();
    if (!state.participants.length || !state.menus.length) {
      return render([el('div', { class: 'card center' }, [
        el('h2', { text: 'Snart klar 🥂' }),
        el('p', { class: 'muted', text: 'Deltagere og menuer er ikke lagt ind endnu. Kig forbi igen lidt senere.' })
      ])]);
    }
    var mine = localStorage.getItem(STORE_KEY);
    if (!selected && mine && state.participants.some(function (p) { return p.name === mine && p.voted; })) {
      return renderThanks(mine);
    }
    if (selected) return renderVote();
    renderNames();
  }

  function renderNames() {
    var buttons = state.participants.map(function (p) {
      return el('button', {
        class: 'name-btn', type: 'button', disabled: p.voted,
        'aria-label': p.voted ? p.name + ' (har stemt)' : p.name,
        onclick: function () { selected = p.name; points = {}; email = ''; renderVote(); window.scrollTo(0, 0); }
      }, [p.name, p.voted ? el('span', { class: 'tick', text: '✓ har stemt' }) : null]);
    });
    render([el('div', { class: 'card' }, [
      el('h2', { text: 'Hvem er du?' }),
      el('p', { class: 'muted', text: 'Vælg dit navn for at afgive din stemme.' }),
      el('div', { class: 'names' }, buttons)
    ])]);
  }

  function renderVote() {
    var R = state.rules;
    var used = sum(points);
    var left = R.TOTAL - used;

    var budget = el('div', { class: 'budget' + (left === 0 ? ' done' : '') }, [
      el('div', { class: 'left' }, [
        el('div', null, [el('strong', { text: String(left) }), ' point tilbage']),
        el('div', { class: 'bar' }, [el('span', { style: 'width:' + (used / R.TOTAL * 100) + '%' })])
      ]),
      el('button', { class: 'btn vote-submit', type: 'button', disabled: left !== 0 || busy || !emailOk(), text: 'Stem', onclick: confirmVote })
    ]);

    var list = state.menus.map(function (m) {
      var v = points[m.id] || 0;
      var href = safeLink(m.link);
      return el('div', { class: 'menu' + (v > 0 ? ' has-points' : '') }, [
        el('div', { class: 'info' }, [
          el('div', { class: 'name', text: m.name }),
          href ? el('a', { href: href, target: '_blank', rel: 'noopener noreferrer', text: 'Se menuen ↗' }) : null
        ]),
        el('div', { class: 'stepper' }, [
          el('button', { type: 'button', 'aria-label': 'Fjern point fra ' + m.name, disabled: v <= 0, text: '−', onclick: function () { change(m.id, -1); } }),
          el('span', { class: 'val', 'aria-live': 'polite', text: String(v) }),
          el('button', { type: 'button', 'aria-label': 'Giv point til ' + m.name, disabled: v >= R.MAX_PER_MENU || left <= 0, text: '+', onclick: function () { change(m.id, 1); } })
        ])
      ]);
    });

    render([
      el('div', { class: 'actions' }, [
        el('div', null, ['Du stemmer som ', el('strong', { text: selected })])
      ]),
      el('p', { class: 'muted', text: 'Fordel præcis ' + R.TOTAL + ' point. Maks ' + R.MAX_PER_MENU + ' point pr. menu – 0 er fint.' }),
      budget,
      el('div', null, list),
      el('div', { class: 'card receipt' }, [
        el('label', { for: 'email', text: 'Vil du have en kvittering på mail? (valgfrit)' }),
        el('input', { id: 'email', type: 'email', inputmode: 'email', autocomplete: 'email', placeholder: 'din@mail.dk', value: email,
          oninput: function (e) {
            email = e.target.value;
            var ok = emailOk();
            e.target.classList.toggle('invalid', !ok);
            $('emailMsg').textContent = ok ? '' : 'Mailadressen ser ikke rigtig ud.';
            document.querySelectorAll('.vote-submit').forEach(function (b) { b.disabled = left !== 0 || busy || !ok; });
          } }),
        el('p', { class: 'msg', id: 'emailMsg' }),
        el('p', { class: 'muted', text: 'Mailen bruges kun til at sende kvitteringen og gemmes ikke.' })
      ]),
      el('button', { class: 'btn block vote-submit', type: 'button', disabled: left !== 0 || busy || !emailOk(), text: left === 0 ? 'Afgiv stemme 🥂' : 'Brug alle ' + R.TOTAL + ' point for at stemme', onclick: confirmVote }),
      el('p', { class: 'msg', id: 'voteMsg', role: 'alert' })
    ]);
  }

  function change(id, delta) {
    var R = state.rules;
    var cur = points[id] || 0;
    var next = cur + delta;
    if (next < 0 || next > R.MAX_PER_MENU) return;
    if (delta > 0 && sum(points) >= R.TOTAL) return;
    points[id] = next;
    var y = window.scrollY;
    renderVote();
    window.scrollTo(0, y);
  }

  function confirmVote() {
    var dlg = $('confirmDialog');
    $('confirmText').textContent = selected + ', din fordeling:';
    var items = state.menus.filter(function (m) { return points[m.id] > 0; })
      .sort(function (a, b) { return points[b.id] - points[a.id]; })
      .map(function (m) {
        return el('li', null, [el('span', { text: m.name }), el('strong', { text: points[m.id] + ' p' })]);
      });
    $('confirmList').replaceChildren.apply($('confirmList'), items);
    $('confirmMail').textContent = email.trim() ? 'Kvittering sendes til ' + email.trim() + '.' : '';
    dlg.returnValue = '';
    dlg.showModal();
    dlg.addEventListener('close', function onClose() {
      dlg.removeEventListener('close', onClose);
      if (dlg.returnValue === 'ok') submitVote();
    });
  }

  function submitVote() {
    busy = true;
    renderVote();
    var payload = {};
    state.menus.forEach(function (m) { payload[m.id] = points[m.id] || 0; });
    apiPost({ action: 'vote', name: selected, points: payload, email: email.trim() }).then(function (s) {
      state = s;
      localStorage.setItem(STORE_KEY, selected);
      var who = selected, mail = email.trim();
      selected = null; points = {}; email = ''; busy = false;
      header();
      renderThanks(who, s.receipt, mail);
      Confetti.burst();
    }).catch(function (err) {
      busy = false;
      renderVote();
      $('voteMsg').textContent = err.message;
      // Opdatér status (fx hvis navnet allerede har stemt fra en anden enhed)
      apiGet().then(function (s) { state = s; header(); }).catch(function () {});
    });
  }

  function receiptText(status, mail) {
    if (status === 'sent' || status === 'demo') return '📧 Kvittering sendt til ' + mail + (status === 'demo' ? ' (ikke i demo)' : '') + '.';
    if (status === 'failed' || status === 'invalid') return 'Kvitteringen kunne ikke sendes, men din stemme er registreret.';
    return null;
  }

  function renderThanks(name, receipt, mail) {
    var rt = receiptText(receipt, mail);
    render([el('div', { class: 'card center' }, [
      el('div', { class: 'winner' }, [
        el('div', { class: 'trophy', text: '🥂' }),
        el('h2', { text: 'Tak, ' + name + '!' }),
        el('p', { text: 'Din stemme er afgivet.' }),
        rt ? el('p', { text: rt }) : null,
        el('p', { class: 'muted', text: 'Resultatet vises her, når afstemningen er lukket.' })
      ]),
      el('div', { class: 'row', style: 'justify-content:center' }, [
        el('button', { class: 'btn ghost', type: 'button', text: 'Opdatér', onclick: function () { load(); } })
      ])
    ])]);
  }

  function renderResults() {
    var r = state.results;
    if (!r) return render([el('div', { class: 'card center' }, [el('p', { text: 'Afstemningen er lukket.' })])]);
    var byId = {};
    r.ranking.forEach(function (x) { byId[x.id] = x; });
    var winners = r.winners.map(function (id) { return byId[id]; });
    var max = Math.max.apply(null, r.ranking.map(function (x) { return x.points; }).concat([1]));

    var hero;
    if (!winners.length) {
      hero = el('div', { class: 'card winner' }, [el('h2', { text: 'Ingen stemmer blev afgivet' })]);
    } else {
      hero = el('div', { class: 'card winner' }, [
        el('div', { class: 'trophy', text: r.tie ? '🤝' : '🏆' }),
        el('p', { class: 'eyebrow', text: r.tie ? 'Uafgjort mellem' : 'Vinderen er' }),
        el('div', null, winners.map(function (w) {
          var href = safeLink(w.link);
          return el('div', { class: 'wname' }, [href ? el('a', { href: href, target: '_blank', rel: 'noopener noreferrer', style: 'color:inherit;text-decoration:none', text: w.name }) : w.name]);
        })),
        el('p', { class: 'muted', text: winners[0].points + ' point · ' + winners[0].supporters + ' ' + (winners[0].supporters === 1 ? 'person' : 'personer') + ' gav point' }),
        r.tie ? el('p', { class: 'muted', text: 'Lige mange point og lige mange personer – I må finde en afgørelse ved bordet 🎲' }) : null
      ]);
    }

    var rows = r.ranking.map(function (x) {
      return el('div', { class: 'result' + (x.rank === 1 && x.points > 0 ? ' first' : '') }, [
        el('div', { class: 'top' }, [
          el('div', null, [el('span', { class: 'rank', text: x.rank + '.' }), el('span', { class: 'name', text: x.name })]),
          el('span', { class: 'pts', text: x.points + ' p' })
        ]),
        el('div', { class: 'bar' }, [el('span', { style: 'width:' + (x.points / max * 100) + '%' })]),
        el('div', { class: 'sub', text: x.supporters + ' ' + (x.supporters === 1 ? 'person' : 'personer') + ' gav point' })
      ]);
    });

    render([hero, el('div', { class: 'card' }, [
      el('h2', { text: 'Samlet resultat' }),
      el('p', { class: 'muted', text: r.voterCount + ' stemmer afgivet. Ved pointlighed vinder menuen, som flest personer gav point.' })
    ].concat(rows))]);
    if (winners.length) setTimeout(Confetti.burst, 300);
  }

  // ---------- Admin ----------

  function setupAdmin() {
    var dlg = $('adminDialog');
    $('adminToggle').addEventListener('click', function () {
      $('adminMsg').textContent = '';
      $('adminPw').value = '';
      dlg.showModal();
    });
    $('adminCancel').addEventListener('click', function () { dlg.close(); });
    $('adminForm').addEventListener('submit', function (e) {
      e.preventDefault();
      if (!state) return;
      var btn = $('adminAction');
      btn.disabled = true;
      $('adminMsg').textContent = '';
      apiPost({ action: state.closed ? 'reopen' : 'close', password: $('adminPw').value }).then(function (s) {
        state = s;
        selected = null;
        dlg.close();
        route();
      }).catch(function (err) {
        $('adminMsg').textContent = err.message;
      }).then(function () { btn.disabled = false; });
    });
  }

  // ---------- Konfetti ----------

  var Confetti = (function () {
    var canvas = $('confetti');
    var ctx = canvas.getContext('2d');
    var parts = [], raf = null;
    var colors = ['#f3d48b', '#e8c982', '#f7ecd2', '#ffffff', '#c9a24d', '#ffd1dc'];
    function resize() {
      var dpr = window.devicePixelRatio || 1;
      canvas.width = innerWidth * dpr; canvas.height = innerHeight * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    function burst() {
      if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      resize();
      for (var i = 0; i < 160; i++) {
        parts.push({
          x: innerWidth / 2 + (Math.random() - .5) * innerWidth * .3,
          y: innerHeight * .35,
          vx: (Math.random() - .5) * 14, vy: -Math.random() * 14 - 4,
          w: 6 + Math.random() * 6, h: 3 + Math.random() * 4,
          r: Math.random() * Math.PI, vr: (Math.random() - .5) * .3,
          c: colors[i % colors.length], life: 0
        });
      }
      if (!raf) raf = requestAnimationFrame(tick);
    }
    function tick() {
      ctx.clearRect(0, 0, innerWidth, innerHeight);
      parts = parts.filter(function (p) { return p.y < innerHeight + 20 && p.life < 400; });
      parts.forEach(function (p) {
        p.vy += .35; p.vx *= .99; p.x += p.vx; p.y += p.vy; p.r += p.vr; p.life++;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r);
        ctx.fillStyle = p.c; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); ctx.restore();
      });
      raf = parts.length ? requestAnimationFrame(tick) : (ctx.clearRect(0, 0, innerWidth, innerHeight), null);
    }
    return { burst: burst };
  })();

  // ---------- Demo-tilstand (ingen backend) ----------

  var Demo = (function () {
    var KEY = 'nytaarsmenu.demo';
    var RULES = { TOTAL: 26, MAX_PER_MENU: 8 };
    function initial() {
      return {
        title: 'Nytårsmenu 2026 (demo)',
        deadline: '2026-12-20T20:00:00+01:00',
        closed: false,
        people: ['Anna', 'Bo', 'Camilla', 'David', 'Eva', 'Frederik', 'Gitte', 'Henrik'],
        menus: [
          { id: 'm1', name: 'Restaurant Guldkant', link: 'https://example.com/1' },
          { id: 'm2', name: 'Champagnekøkkenet', link: 'https://example.com/2' },
          { id: 'm3', name: 'Nordisk Nytår', link: 'https://example.com/3' },
          { id: 'm4', name: 'Bistro Tolv Slag', link: 'https://example.com/4' },
          { id: 'm5', name: 'Fyrværkeri Fusion', link: 'https://example.com/5' },
          { id: 'm6', name: 'Klassisk Kransekage', link: 'https://example.com/6' },
          { id: 'm7', name: 'Midnatsmenuen', link: 'https://example.com/7' }
        ],
        votes: []
      };
    }
    function db() { try { return JSON.parse(localStorage.getItem(KEY)) || initial(); } catch (e) { return initial(); } }
    function save(d) { localStorage.setItem(KEY, JSON.stringify(d)); }
    function results(d) {
      var by = {};
      d.menus.forEach(function (m) { by[m.id] = { id: m.id, name: m.name, link: m.link, points: 0, supporters: 0 }; });
      var voters = {};
      d.votes.forEach(function (v) { voters[v.name] = 1; var r = by[v.menuId]; r.points += v.points; if (v.points > 0) r.supporters++; });
      var list = Object.keys(by).map(function (k) { return by[k]; });
      list.sort(function (a, b) { return (b.points - a.points) || (b.supporters - a.supporters) || a.name.localeCompare(b.name); });
      var rank = 0;
      list.forEach(function (r, i) { var p = list[i - 1]; if (!p || p.points !== r.points || p.supporters !== r.supporters) rank = i + 1; r.rank = rank; });
      var w = list.filter(function (r) { return r.rank === 1 && r.points > 0; });
      return { ranking: list, winners: w.map(function (x) { return x.id; }), tie: w.length > 1, voterCount: Object.keys(voters).length };
    }
    function view(d) {
      var voted = {};
      d.votes.forEach(function (v) { voted[v.name] = true; });
      return {
        title: d.title, deadline: d.deadline, closed: d.closed, rules: RULES,
        participants: d.people.map(function (n) { return { name: n, voted: !!voted[n] }; }),
        menus: d.menus, results: d.closed ? results(d) : null
      };
    }
    function later(fn) {
      return new Promise(function (res, rej) { setTimeout(function () { try { res(fn()); } catch (e) { rej(e); } }, 250); });
    }
    return {
      get: function () { return later(function () { return view(db()); }); },
      post: function (b) {
        return later(function () {
          var d = db();
          if (b.action === 'vote') {
            if (d.closed) throw new Error('Afstemningen er lukket.');
            if (d.votes.some(function (v) { return v.name === b.name; })) throw new Error(b.name + ' har allerede stemt.');
            var t = 0;
            d.menus.forEach(function (m) { var p = b.points[m.id] || 0; if (p < 0 || p > RULES.MAX_PER_MENU) throw new Error('Ugyldige point'); t += p; });
            if (t !== RULES.TOTAL) throw new Error('Du skal bruge præcis ' + RULES.TOTAL + ' point.');
            d.menus.forEach(function (m) { d.votes.push({ name: b.name, menuId: m.id, points: b.points[m.id] || 0 }); });
            save(d);
            var v = view(d);
            v.receipt = b.email ? 'demo' : null;
            return v;
          } else if (b.action === 'close' || b.action === 'reopen') {
            if (b.password !== 'demo') throw new Error('Forkert kodeord. (Demo: brug "demo")');
            d.closed = b.action === 'close';
          }
          save(d);
          return view(d);
        });
      }
    };
  })();

  // ---------- Start ----------

  if (DEMO) {
    document.body.insertBefore(el('div', { class: 'demo-banner' }, [
      'Demo-tilstand – data gemmes kun i din browser. Admin-kodeord: "demo". ',
      el('button', { class: 'linklike', style: 'color:#1b1405;padding:0', type: 'button', text: 'Nulstil', onclick: function () { localStorage.removeItem('nytaarsmenu.demo'); localStorage.removeItem(STORE_KEY); location.reload(); } })
    ]), document.body.firstChild);
  }
  setupAdmin();
  load();
})();
