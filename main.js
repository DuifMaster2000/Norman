/* ============================================================================
   EMBERFALL — Frontier War
   A side-view (2.5D) open-world strategy game in vanilla JS + Canvas.

   FILE MAP
     1. CONFIG ......... tunable constants, unit/building definitions
     2. UTIL ........... math helpers, seeded RNG, color tools
     3. AUDIO .......... tiny WebAudio synthesizer (no assets needed)
     4. WORLD .......... random terrain generation, ground sampling
     5. STATE .......... entity stores, player economies
     6. ECONOMY ........ costs, population, training, building placement
     7. SIMULATION ..... units, buildings, combat, projectiles, particles
     8. AI ............. enemy commander with adaptive difficulty
     9. FOG OF WAR ..... visibility grid
    10. INPUT ......... mouse / keyboard, selection, commands
    11. RENDER ........ parallax sky, layered 2.5D terrain, entities, FX
    12. MINIMAP / UI .. HUD wiring
    13. MAIN LOOP ..... fixed-step update + draw
   ============================================================================ */
(() => {
'use strict';

/* ============================== 1. CONFIG =============================== */
const WORLD_W   = 6400;          // world width in px
const FOG_RES   = 32;            // fog column width
const CARRY_CAP = 10;            // resources a worker carries per trip
const POP_BASE  = 8;             // starting population cap
const POP_HOUSE = 5;             // cap added per House
const POP_MAX   = 60;

const TEAM = { player:{col:'#3aa0ff', dark:'#1d5d99'}, ai:{col:'#ff5a4e', dark:'#8f2c25'} };

// Units: hp / speed / attack / defense / range / sight / cost / train time
const UNIT_DEFS = {
  worker : {hp:45,  speed:72, atk:3,  def:0, range:16,  aggro:0,   sight:240, cost:{food:50},                time:6,  label:'Worker'},
  soldier: {hp:115, speed:60, atk:12, def:3, range:24,  aggro:200, sight:260, cost:{food:60, minerals:20},   time:8,  label:'Soldier'},
  archer : {hp:70,  speed:66, atk:9,  def:1, range:175, aggro:240, sight:300, cost:{food:50, minerals:35},   time:9,  label:'Archer'},
};

// Buildings: size, hp, cost, build time, what they do (see update loop)
const BUILD_DEFS = {
  base    :{hp:1600, w:150, h:112, depth:26, sight:380, cost:{},                              time:0,  label:'Town Hall'},
  house   :{hp:300,  w:72,  h:58,  depth:15, sight:210, cost:{wood:50},                       time:8,  label:'House'},
  farm    :{hp:250,  w:104, h:40,  depth:12, sight:200, cost:{wood:60},                       time:10, label:'Farm'},
  mine    :{hp:350,  w:84,  h:60,  depth:18, sight:210, cost:{wood:80, stone:40},             time:12, label:'Mine'},
  barracks:{hp:560,  w:112, h:80,  depth:20, sight:250, cost:{wood:100, stone:60},            time:14, label:'Barracks'},
  factory :{hp:520,  w:106, h:86,  depth:20, sight:240, cost:{wood:120, stone:80, minerals:40}, time:16, label:'Weapon Factory'},
  tower   :{hp:430,  w:46,  h:112, depth:13, sight:340, cost:{stone:80, wood:30},             time:12, label:'Watchtower'},
};
const FARM_RATE = 0.9, MINE_RATE = 0.7;          // passive production /sec
const TOWER_RANGE = 290, TOWER_DMG = 13, TOWER_CD = 1.15;
const MINE_NEAR_CRYSTAL = 150;                   // mines must sit near a seam

// Resource nodes
const NODE_DEFS = {
  tree   :{res:'wood',     amount:160, rate:2.2},
  rock   :{res:'stone',    amount:220, rate:1.8},
  crystal:{res:'minerals', amount:340, rate:1.3},
  bush   :{res:'food',     amount:200, rate:2.2},
};

const UPGRADES = {
  weapons:{max:3, cost:l=>({minerals:60+60*l}), label:'Weapons'},   // +25% atk /lvl
  armor  :{max:3, cost:l=>({minerals:50+50*l, stone:30}), label:'Armor'}, // +1.5 def /lvl
};

/* =============================== 2. UTIL ================================ */
const clamp = (v,a,b)=> v<a?a : v>b?b : v;
const lerp  = (a,b,t)=> a+(b-a)*t;
const dist  = (a,b)=> Math.hypot(a.x-b.x, (a.y||0)-(b.y||0));
function mulberry32(seed){ return function(){ seed|=0; seed=seed+0x6D2B79F5|0;
  let t=Math.imul(seed^seed>>>15,1|seed); t=t+Math.imul(t^t>>>7,61|t)^t;
  return ((t^t>>>14)>>>0)/4294967296; };}
const rng = mulberry32((Math.random()*1e9)|0);
const rand = (a,b)=> a + rng()*(b-a);
function shade(hex, f){           // multiply a hex color's brightness by f
  const n=parseInt(hex.slice(1),16);
  const r=clamp(((n>>16)&255)*f,0,255), g=clamp(((n>>8)&255)*f,0,255), b=clamp((n&255)*f,0,255);
  return `rgb(${r|0},${g|0},${b|0})`;
}
let _id=1; const nid = ()=>_id++;

/* =============================== 3. AUDIO =============================== */
// Tiny synth — every sound is generated, so the game ships with zero assets.
const Sound = (()=> {
  let ctx=null, muted=false;
  const ac = ()=> ctx || (ctx = new (window.AudioContext||window.webkitAudioContext)());
  function tone(freq, dur, type='sine', gain=0.06, slide=0){
    if (muted) return;
    try{
      const c=ac(), o=c.createOscillator(), g=c.createGain();
      o.type=type; o.frequency.setValueAtTime(freq, c.currentTime);
      if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30,freq+slide), c.currentTime+dur);
      g.gain.setValueAtTime(gain, c.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime+dur);
      o.connect(g).connect(c.destination); o.start(); o.stop(c.currentTime+dur);
    }catch(e){/* audio unavailable — play silent */}
  }
  return {
    select : ()=> tone(660,.07,'triangle',.05),
    command: ()=> tone(440,.08,'triangle',.05,120),
    place  : ()=> tone(190,.18,'sawtooth',.05,-60),
    train  : ()=> tone(520,.12,'square',.035,180),
    gather : ()=> tone(240,.05,'square',.025),
    hit    : ()=> tone(120,.07,'square',.05,-40),
    arrow  : ()=> tone(880,.06,'sine',.03,-500),
    upgrade: ()=> { tone(420,.1,'triangle',.06,200); setTimeout(()=>tone(640,.14,'triangle',.06,260),90); },
    alarm  : ()=> { tone(300,.22,'sawtooth',.07,-120); setTimeout(()=>tone(300,.22,'sawtooth',.07,-120),260); },
    boom   : ()=> tone(70,.5,'sawtooth',.1,-40),
    win    : ()=> [440,554,659,880].forEach((f,i)=> setTimeout(()=>tone(f,.3,'triangle',.07),i*140)),
    lose   : ()=> [392,330,262,196].forEach((f,i)=> setTimeout(()=>tone(f,.35,'sawtooth',.06),i*170)),
  };
})();

/* =============================== 4. WORLD =============================== */
// Random heightfield: layered sines + a smoothed seeded walk, flattened near bases.
const G_STEP = 16, G_N = (WORLD_W/G_STEP)+2;
const BASE_X_P = 430, BASE_X_A = WORLD_W-430;   // town hall positions
const gh = new Float32Array(G_N);
(function genTerrain(){
  const p1=rand(0,6.28), p2=rand(0,6.28), p3=rand(0,6.28);
  let walk=0;
  for (let i=0;i<G_N;i++){
    walk += rand(-0.004,0.004); walk*=0.985;
    let v = 0.70
      + 0.045*Math.sin(i*0.046+p1)
      + 0.028*Math.sin(i*0.105+p2)
      + 0.018*Math.sin(i*0.021+p3)
      + walk;
    // flatten plateaus around both bases so towns sit on level ground
    const x=i*G_STEP;
    for (const bx of [BASE_X_P, BASE_X_A]){
      const d=Math.abs(x-bx);
      if (d<420) v = lerp(0.72, v, clamp((d-180)/240,0,1));
    }
    gh[i]=clamp(v,0.55,0.86);
  }
})();
function groundY(x, H){           // world x -> ground screen y (H = canvas height)
  const f = clamp(x,0,WORLD_W-1)/G_STEP, i=f|0, t=f-i;
  return (gh[i]*(1-t)+gh[Math.min(i+1,G_N-1)]*t)*H;
}

/* =============================== 5. STATE =============================== */
const state = {
  t:0, camX:0, paused:true, over:null,
  units:[], buildings:[], nodes:[], shots:[], parts:[],
  sel:[],                      // selected entities (player's)
  placing:null,                // building type being placed, or null
  mouse:{x:0,y:0,wx:0,down:false,box:null},
  fogVis:new Uint8Array(Math.ceil(WORLD_W/FOG_RES)),
  fogExp:new Uint8Array(Math.ceil(WORLD_W/FOG_RES)),
  alarmAt:-99,
};
const players = {
  player:{ res:{food:200, wood:150, stone:50, minerals:0}, up:{weapons:0, armor:0} },
  ai    :{ res:{food:200, wood:150, stone:50, minerals:0}, up:{weapons:0, armor:0} },
};
const enemyOf = o => o==='player' ? 'ai' : 'player';

/* ============================== 6. ECONOMY ============================== */
const canAfford = (o,cost)=> Object.entries(cost).every(([k,v])=> players[o].res[k]>=v);
const pay       = (o,cost)=> Object.entries(cost).forEach(([k,v])=> players[o].res[k]-=v);
const popOf     = o => state.units.filter(u=>u.owner===o).length
                     + state.buildings.filter(b=>b.owner===o).reduce((s,b)=>s+b.queue.length,0);
const popCap    = o => Math.min(POP_MAX, POP_BASE + POP_HOUSE *
                     state.buildings.filter(b=>b.owner===o && b.type==='house' && b.done).length);
const baseOf    = o => state.buildings.find(b=>b.owner===o && b.type==='base');
const milPower  = o => state.units.filter(u=>u.owner===o && u.type!=='worker')
                     .reduce((s,u)=> s + u.hp*0.5 + effAtk(u)*8, 0);

function makeUnit(owner, type, x){
  const d=UNIT_DEFS[type];
  const u={ id:nid(), owner, type, x, hp:d.hp, maxHp:d.hp,
    state:'idle', dest:null, target:null, node:null, carry:0, carryRes:null,
    cd:0, walk:rand(0,6), flash:0 };
  state.units.push(u); return u;
}
function makeBuilding(owner, type, x, instant){
  const d=BUILD_DEFS[type];
  const b={ id:nid(), owner, type, x, hp:instant?d.hp:d.hp*0.12, maxHp:d.hp,
    done:!!instant, prog:instant?1:0, queue:[], cd:0, flash:0, smoke:0 };
  state.buildings.push(b); return b;
}
// Is there room to drop a building of `type` at world x for `owner`?
function placeOK(owner, type, x){
  const d=BUILD_DEFS[type];
  if (x-d.w/2<40 || x+d.w/2>WORLD_W-40) return false;
  for (const b of state.buildings){
    const bd=BUILD_DEFS[b.type];
    if (Math.abs(b.x-x) < (bd.w+d.w)/2 + 14) return false;       // overlap
  }
  // territory: within reach of one of your finished buildings
  const near = state.buildings.some(b=> b.owner===owner && b.done && Math.abs(b.x-x)<520);
  if (!near) return false;
  if (type==='mine'){                                            // mines need a seam
    const seam = state.nodes.some(n=> n.type==='crystal' && n.amount>0 && Math.abs(n.x-x)<MINE_NEAR_CRYSTAL);
    if (!seam) return false;
  }
  return true;
}
function tryBuild(owner, type, x, announce){
  const d=BUILD_DEFS[type];
  if (!canAfford(owner,d.cost) || !placeOK(owner,type,x)) return null;
  pay(owner,d.cost);
  const b=makeBuilding(owner,type,x,false);
  burst(x, 0, 8, '#cfc6b4', 'ground');
  if (owner==='player'){ Sound.place(); if(announce) log(`${d.label} under construction.`); }
  return b;
}
function tryTrain(owner, type){
  const d=UNIT_DEFS[type];
  const src = type==='worker' ? baseOf(owner)
    : state.buildings.find(b=>b.owner===owner && b.type==='barracks' && b.done && b.queue.length<5);
  if (!src || !src.done) return false;
  if (popOf(owner)+1 > popCap(owner)) { if(owner==='player') log('Population cap reached — build a House.','warn'); return false; }
  if (!canAfford(owner,d.cost)) return false;
  pay(owner,d.cost);
  src.queue.push({type, t:0, need:d.time});
  if (owner==='player') Sound.train();
  return true;
}
function tryUpgrade(owner, key){
  const p=players[owner], U=UPGRADES[key], lv=p.up[key];
  if (lv>=U.max) return false;
  const hasFactory = state.buildings.some(b=>b.owner===owner && b.type==='factory' && b.done);
  if (!hasFactory){ if(owner==='player') log('Build a Weapon Factory first.','warn'); return false; }
  const cost=U.cost(lv);
  if (!canAfford(owner,cost)) return false;
  pay(owner,cost); p.up[key]=lv+1;
  if (owner==='player'){ Sound.upgrade(); log(`${U.label} forged to level ${lv+1}.`,'good'); }
  return true;
}
const effAtk = u => UNIT_DEFS[u.type].atk * (1 + 0.25*players[u.owner].up.weapons);
const effDef = u => UNIT_DEFS[u.type].def + 1.5*players[u.owner].up.armor;

/* ============================ 7. SIMULATION ============================= */
function damage(victim, raw, attacker){
  const def = victim.maxHp && victim.type in UNIT_DEFS ? effDef(victim) : 2;
  const dmg = Math.max(1, raw - def*0.5) * rand(0.85,1.15);
  victim.hp -= dmg; victim.flash = 0.12;
  if (victim.hp<=0) kill(victim, attacker);
  // base-under-attack klaxon (throttled)
  if (victim.owner==='player' && victim.type==='base' && state.t-state.alarmAt>12){
    state.alarmAt=state.t; Sound.alarm(); log('Your Town Hall is under attack!','warn');
  }
}
function kill(e, by){
  if (e.type in UNIT_DEFS){
    state.units.splice(state.units.indexOf(e),1);
    burst(e.x, -14, 10, e.owner==='player'?'#7fb6ff':'#ff8d84');
    if (e.owner==='player') Sound.hit();
  } else {
    state.buildings.splice(state.buildings.indexOf(e),1);
    burst(e.x, -30, 26, '#d8cdb8'); burst(e.x, -10, 18, '#7a7268');
    Sound.boom();
    if (e.type==='base') endGame(enemyOf(e.owner));               // <-- win condition
    else if (e.owner==='player') log(`${BUILD_DEFS[e.type].label} destroyed!`,'warn');
    else log(`Enemy ${BUILD_DEFS[e.type].label} razed.`,'good');
  }
}
function nearestEnemy(e, range){
  let best=null, bd=range;
  for (const u of state.units)     if (u.owner!==e.owner){ const d=Math.abs(u.x-e.x); if (d<bd){bd=d;best=u;} }
  for (const b of state.buildings) if (b.owner!==e.owner){ const d=Math.abs(b.x-e.x)-BUILD_DEFS[b.type].w/2; if (d<bd){bd=d;best=b;} }
  return best;
}
function nearestNode(x, type){
  let best=null, bd=1e9;
  for (const n of state.nodes){
    if (n.amount<=0) continue;
    if (type && n.type!==type) continue;
    const d=Math.abs(n.x-x); if (d<bd){bd=d;best=n;}
  }
  return best;
}
const alive = e => !!e && (e.amount !== undefined
  ? e.amount > 0
  : e.hp > 0 && (state.units.includes(e) || state.buildings.includes(e)));

function updateUnit(u, dt){
  const d=UNIT_DEFS[u.type];
  u.cd=Math.max(0,u.cd-dt); u.flash=Math.max(0,u.flash-dt);

  /* --- auto-acquire: fighters engage enemies that wander into aggro range --- */
  if (u.type!=='worker' && u.state!=='fight'){
    const foe = nearestEnemy(u, d.aggro);
    if (foe){ u.target=foe; u.prevState=u.state; u.prevDest=u.dest; u.state='fight'; }
  }
  /* --- workers flee from nearby fighters --- */
  if (u.type==='worker'){
    const foe = nearestEnemy(u, 110);
    if (foe && foe.type!=='worker' && foe.type in UNIT_DEFS){
      const home=baseOf(u.owner);
      if (home){ u.state='move'; u.dest = home.x + (u.x>home.x? 90:-90); }
    }
  }

  switch (u.state){
    case 'idle': break;

    case 'move': case 'amove': {
      if (u.dest==null){ u.state='idle'; break; }
      const dx=u.dest-u.x, sp=d.speed*dt;
      if (Math.abs(dx)<=sp+4){ u.x=u.dest; u.dest=null;
        u.state = (u.type==='worker' && u.node) ? 'toNode' : 'idle'; }
      else { u.x+=Math.sign(dx)*sp; u.walk+=dt*9; }
      break;
    }

    case 'fight': {
      if (!alive(u.target)){ u.target=null;
        u.state = u.prevState==='amove' ? 'amove' : (u.type==='worker' ? 'idle' : 'idle');
        u.dest  = u.prevState==='amove' ? u.prevDest : null;
        if (u.state==='amove' && u.dest==null) u.state='idle';
        break; }
      const tw = u.target.type in BUILD_DEFS ? BUILD_DEFS[u.target.type].w/2 : 8;
      const gap = Math.abs(u.target.x-u.x)-tw;
      if (gap > d.range){ u.x += Math.sign(u.target.x-u.x)*d.speed*dt; u.walk+=dt*9; }
      else if (u.cd<=0){
        u.cd = 1.0;
        if (u.type==='archer'){ Sound.arrow();
          state.shots.push({x:u.x, y:-26, target:u.target, dmg:effAtk(u), owner:u.owner, sp:420}); }
        else { damage(u.target, effAtk(u), u); if (u.owner==='player'||rng()<0.3) Sound.hit();
          burst(u.target.x, -18, 3, '#ffd9a0'); }
      }
      break;
    }

    /* ---------------- worker gathering loop ---------------- */
    case 'toNode': {
      if (!alive(u.node)){ u.node=nearestNode(u.x, u.node?.type); if(!u.node){u.state='idle';break;} }
      const dx=u.node.x-u.x;
      if (Math.abs(dx)<20) u.state='gather';
      else { u.x+=Math.sign(dx)*d.speed*dt; u.walk+=dt*9; }
      break;
    }
    case 'gather': {
      if (!alive(u.node)){ u.state='toNode'; u.node=nearestNode(u.x, u.node?.type); if(!u.node)u.state='idle'; break; }
      const nd=NODE_DEFS[u.node.type];
      const take=Math.min(nd.rate*dt, u.node.amount, CARRY_CAP-u.carry);
      u.node.amount-=take; u.carry+=take; u.carryRes=nd.res;
      if (rng()<dt*3) burst(u.node.x, -20, 1, '#e9dcb8');
      if (u.carry>=CARRY_CAP-0.01 || u.node.amount<=0) u.state='deposit';
      break;
    }
    case 'deposit': {
      const home=baseOf(u.owner);
      if (!home){ u.state='idle'; break; }
      const dx=home.x-u.x;
      if (Math.abs(dx)<BUILD_DEFS.base.w/2+6){
        players[u.owner].res[u.carryRes]+=u.carry; u.carry=0;
        if (u.owner==='player') Sound.gather();
        if (alive(u.node)) u.state='toNode';
        else { u.node=nearestNode(u.x, u.node?.type); u.state=u.node?'toNode':'idle'; }
      } else { u.x+=Math.sign(dx)*d.speed*dt; u.walk+=dt*9; }
      break;
    }
  }
  /* attack-move: scan while travelling */
  if (u.state==='amove' && u.type!=='worker'){
    const foe=nearestEnemy(u, d.aggro);
    if (foe){ u.target=foe; u.prevState='amove'; u.prevDest=u.dest; u.state='fight'; }
  }
}

function updateBuilding(b, dt){
  const d=BUILD_DEFS[b.type];
  b.flash=Math.max(0,b.flash-dt);
  if (!b.done){                                     // self-raising construction
    b.prog=Math.min(1, b.prog + dt/d.time);
    b.hp  =Math.min(d.hp, d.hp*(0.12+0.88*b.prog));
    if (b.prog>=1){ b.done=true;
      if (b.owner==='player') log(`${d.label} complete.`,'good'); }
    return;
  }
  // passive production
  if (b.type==='farm') players[b.owner].res.food += FARM_RATE*dt;
  if (b.type==='mine') players[b.owner].res.minerals += MINE_RATE*dt;
  if (b.type==='factory'){ b.smoke+=dt; if (b.smoke>0.5){ b.smoke=0;
      smoke(b.x+d.w/2-14, -d.h-d.depth); } }
  // training queue
  if (b.queue.length){
    const job=b.queue[0]; job.t+=dt;
    if (job.t>=job.need){
      b.queue.shift();
      const u=makeUnit(b.owner, job.type, b.x + (b.owner==='player'? d.w/2+18 : -d.w/2-18));
      if (job.type==='worker'){ u.node=nearestNode(u.x,null); if (u.node) u.state='toNode'; }
      if (b.owner==='player') log(`${UNIT_DEFS[job.type].label} ready.`);
    }
  }
  // towers shoot
  if (b.type==='tower'){
    b.cd=Math.max(0,b.cd-dt);
    if (b.cd<=0){
      const foe=nearestEnemy(b, TOWER_RANGE);
      if (foe && foe.type in UNIT_DEFS){
        b.cd=TOWER_CD;
        state.shots.push({x:b.x, y:-d.h-d.depth+8, target:foe,
          dmg:TOWER_DMG*(1+0.25*players[b.owner].up.weapons), owner:b.owner, sp:480});
        if (b.owner==='player') Sound.arrow();
      }
    }
  }
}

function updateShots(dt, H){
  for (let i=state.shots.length-1;i>=0;i--){
    const s=state.shots[i];
    if (!alive(s.target)){ state.shots.splice(i,1); continue; }
    const ty = -(s.target.type in BUILD_DEFS ? BUILD_DEFS[s.target.type].h/2 : 16);
    const dx=s.target.x-s.x, dy=ty-s.y, dd=Math.hypot(dx,dy);
    if (dd<12){ damage(s.target, s.dmg, null); burst(s.target.x, ty, 4, '#ffe2a8');
      state.shots.splice(i,1); continue; }
    s.x+=dx/dd*s.sp*dt; s.y+=dy/dd*s.sp*dt;
  }
}

/* particles: {x, yOff, vx, vy, life, col} — yOff is relative to ground line */
function burst(x, yOff, n, col){
  for (let i=0;i<n;i++) state.parts.push({x:x+rand(-8,8), y:yOff+rand(-6,6),
    vx:rand(-50,50), vy:rand(-90,-20), life:rand(.4,.9), col});
}
function smoke(x,yOff){ state.parts.push({x, y:yOff, vx:rand(-6,6), vy:rand(-26,-16),
  life:rand(1.4,2.2), col:'rgba(150,150,150,0.5)', smoke:true}); }
function updateParts(dt){
  for (let i=state.parts.length-1;i>=0;i--){
    const p=state.parts[i]; p.life-=dt;
    if (p.life<=0){ state.parts.splice(i,1); continue; }
    p.x+=p.vx*dt; p.y+=p.vy*dt;
    if (!p.smoke) p.vy+=240*dt;
  }
}

/* ================================ 8. AI ================================= */
/* The enemy commander. Runs a build order, balances its worker economy,
   masses an army and attacks in waves. An *adaptive intensity* dial reads
   the balance of power every few seconds:
     player winning  -> intensity rises  -> faster training, bolder attacks
     player losing   -> intensity falls  -> AI dawdles and makes mistakes   */
const AI = {
  intensity:1, tick:0, evalT:0, attackCd:25, buildI:0, lastThink:'',
  order:['farm','house','barracks','farm','mine','house','tower','factory',
         'barracks','house','tower','farm','house','tower','farm','house'],

  workerTarget(){ return clamp(Math.round(5+3*this.intensity), 5, 10); },
  armyCap(){ return clamp(Math.round(6+7*this.intensity), 6, 16); },
  attackSize(){ return clamp(Math.round(9-3.5*this.intensity), 3, 9); },

  evaluate(dt){
    this.evalT+=dt; if (this.evalT<6) return; this.evalT=0;
    const ps = milPower('player') + popOf('player')*8
             + state.buildings.filter(b=>b.owner==='player'&&b.done).length*22;
    const as = milPower('ai') + popOf('ai')*8
             + state.buildings.filter(b=>b.owner==='ai'&&b.done).length*22;
    const ratio = ps/Math.max(40,as);
    // ease toward target so difficulty shifts feel organic, not twitchy
    this.intensity = clamp(lerp(this.intensity, clamp(ratio,0.55,1.8), 0.35), 0.55, 1.8);
  },

  update(dt){
    this.evaluate(dt);
    // passive trickle keeps the AI functional even if raided — scales with intensity
    const tr = this.intensity;
    const r=players.ai.res;
    r.food+=0.45*tr*dt; r.wood+=0.40*tr*dt; r.stone+=0.25*tr*dt; r.minerals+=0.22*tr*dt;

    this.tick+=dt; if (this.tick<2) return; this.tick=0;
    // when coasting (player is behind) the AI sometimes just... forgets to act
    if (this.intensity<0.8 && rng()<0.35) return;

    const base=baseOf('ai'); if (!base) return;
    const myUnits = state.units.filter(u=>u.owner==='ai');
    const workers = myUnits.filter(u=>u.type==='worker');
    const army    = myUnits.filter(u=>u.type!=='worker');

    /* ---- economy: keep workers flowing and pointed at scarce resources ---- */
    if (workers.length + (base.queue.length||0) < this.workerTarget()) tryTrain('ai','worker');
    for (const w of workers){
      if (w.state!=='idle') continue;
      const need = r.food<140?'bush' : r.wood<140?'tree' : r.stone<100?'rock' : 'crystal';
      w.node = nearestNode(w.x, need) || nearestNode(w.x, null);
      if (w.node) w.state='toNode';
    }

    /* ---- construction: march the build order outward (territory expansion) ---- */
    if (this.buildI < this.order.length){
      const type=this.order[this.buildI], def=BUILD_DEFS[type];
      if (canAfford('ai',def.cost)){
        let placed=null;
        if (type==='mine'){
          const seam=state.nodes.find(n=>n.type==='crystal'&&n.amount>0&&n.x>WORLD_W*0.45);
          if (seam) for (const off of [-60,60,-110,110])
            if (!placed) placed=tryBuild('ai',type,seam.x+off);
          if (!placed) this.buildI++;                       // no seam reachable — skip
        } else {
          // expand toward the middle of the map, slot by slot
          for (let n=1;n<=22 && !placed;n++){
            const x=base.x - 130 - n*95 + rand(-18,18);
            placed=tryBuild('ai',type,x) || tryBuild('ai',type,base.x+110+n*40);
          }
        }
        if (placed) this.buildI++;
      }
    }

    /* ---- military: keep a mixed army topped up ---- */
    if (army.length + state.buildings.filter(b=>b.owner==='ai'&&b.type==='barracks')
        .reduce((s,b)=>s+b.queue.length,0) < this.armyCap()){
      tryTrain('ai', rng()<0.62?'soldier':'archer');
    }
    if (this.intensity>1.1){ tryUpgrade('ai','weapons') || tryUpgrade('ai','armor'); }

    /* ---- defense beats offense: rally on intruders near home ---- */
    const intruder = state.units.find(u=>u.owner==='player' && u.type!=='worker'
                      && Math.abs(u.x-base.x)<760);
    if (intruder){
      for (const s of army){ if (s.state!=='fight'){ s.state='amove'; s.dest=intruder.x; } }
      this.lastThink='defending';
      return;
    }

    /* ---- offense: strike when the wave is big enough ---- */
    this.attackCd -= 2;
    const pBase=baseOf('player');
    const restless = this.attackCd<=-30 && army.length>=3;   // overdue: raid anyway
    if (pBase && this.attackCd<=0 && (army.length>=this.attackSize() || restless)){
      this.attackCd = clamp(46/this.intensity, 22, 80);
      for (const s of army){ s.state='amove'; s.dest=pBase.x + rand(-40,40); }
      this.lastThink='attacking';
      if (this.intensity>1.25) log('Scouts report a large enemy warband on the move!','warn');
      else log('Enemy forces are advancing!','warn');
    }
  },
};

/* ============================= 9. FOG OF WAR ============================ */
let fogT=0;
function updateFog(dt){
  fogT+=dt; if (fogT<0.2) return; fogT=0;
  state.fogVis.fill(0);
  const mark=(x,s)=>{ const a=Math.max(0,((x-s)/FOG_RES)|0), b=Math.min(state.fogVis.length-1,((x+s)/FOG_RES)|0);
    for (let i=a;i<=b;i++){ state.fogVis[i]=1; state.fogExp[i]=1; } };
  for (const u of state.units)     if (u.owner==='player') mark(u.x, UNIT_DEFS[u.type].sight);
  for (const b of state.buildings) if (b.owner==='player') mark(b.x, BUILD_DEFS[b.type].sight);
}
const visAt = x => state.fogVis[clamp((x/FOG_RES)|0,0,state.fogVis.length-1)]===1;
const expAt = x => state.fogExp[clamp((x/FOG_RES)|0,0,state.fogExp.length-1)]===1;

/* =============================== 10. INPUT ============================== */
const cv = document.getElementById('game');
const ctx = cv.getContext('2d');
function resize(){ cv.width=innerWidth; cv.height=innerHeight; }
addEventListener('resize', resize); resize();

const keys={};
addEventListener('keydown', e=>{
  keys[e.key.toLowerCase()]=true;
  if (e.key==='Escape'){ state.placing=null; state.sel=[]; }
  if (e.key.toLowerCase()==='p' && !state.over && helpHidden()) togglePause();
  if (e.key.toLowerCase()==='h') state.camX = clamp(BASE_X_P-cv.width/2, 0, WORLD_W-cv.width);
});
addEventListener('keyup', e=> keys[e.key.toLowerCase()]=false);

cv.addEventListener('wheel', e=>{ state.camX += e.deltaY*1.4; e.preventDefault(); }, {passive:false});

function mpos(e){ const r=cv.getBoundingClientRect();
  return {x:e.clientX-r.left, y:e.clientY-r.top}; }

cv.addEventListener('mousemove', e=>{
  const m=mpos(e); state.mouse.x=m.x; state.mouse.y=m.y; state.mouse.wx=state.camX+m.x;
  if (state.mouse.box) { state.mouse.box.x1=m.x; state.mouse.box.y1=m.y; }
});
cv.addEventListener('mousedown', e=>{
  if (e.button!==0) return;
  const m=mpos(e);
  if (state.placing){                                  // drop the building
    const ok = tryBuild('player', state.placing, state.camX+m.x, true);
    if (ok){ if (!e.shiftKey) state.placing=null; }
    else log('Cannot build here — needs open ground inside your territory'+
             (state.placing==='mine'?' beside a crystal seam.':'.'),'warn');
    return;
  }
  state.mouse.box={x0:m.x, y0:m.y, x1:m.x, y1:m.y};
});
cv.addEventListener('mouseup', e=>{
  if (e.button!==0 || !state.mouse.box) return;
  const b=state.mouse.box; state.mouse.box=null;
  const x0=Math.min(b.x0,b.x1), x1=Math.max(b.x0,b.x1);
  const y0=Math.min(b.y0,b.y1), y1=Math.max(b.y0,b.y1);
  const H=cv.height;
  if (x1-x0>7 || y1-y0>7){                             // marquee select
    state.sel = state.units.filter(u=>{
      if (u.owner!=='player') return false;
      const sx=u.x-state.camX, sy=groundY(u.x,H)-18;
      return sx>=x0&&sx<=x1&&sy>=y0-20&&sy<=y1+20;
    });
    if (state.sel.length) Sound.select();
  } else {                                             // single click pick
    const wx=state.camX+x0;
    let pick = state.units.find(u=>u.owner==='player' && Math.abs(u.x-wx)<16
                 && Math.abs(groundY(u.x,H)-18-y0)<34);
    if (!pick) pick = state.buildings.find(bb=>bb.owner==='player'
                 && Math.abs(bb.x-wx)<BUILD_DEFS[bb.type].w/2
                 && y0>groundY(bb.x,H)-BUILD_DEFS[bb.type].h-BUILD_DEFS[bb.type].depth-10
                 && y0<groundY(bb.x,H)+8);
    state.sel = pick?[pick]:[];
    if (pick) Sound.select();
  }
});
cv.addEventListener('contextmenu', e=>{
  e.preventDefault();
  if (state.placing){ state.placing=null; return; }
  const m=mpos(e), wx=state.camX+m.x;
  const sel=state.sel.filter(s=>s.type in UNIT_DEFS);
  if (!sel.length) return;
  // target an enemy?
  const foe = state.units.find(u=>u.owner==='ai' && visAt(u.x) && Math.abs(u.x-wx)<24)
           || state.buildings.find(b=>b.owner==='ai' && expAt(b.x) && Math.abs(b.x-wx)<BUILD_DEFS[b.type].w/2+10);
  // or a resource node?
  const node = nearestNode(wx,null);
  const nodeHit = node && Math.abs(node.x-wx)<26 ? node : null;
  let i=0;
  for (const u of sel){
    if (foe && u.type!=='worker'){ u.target=foe; u.state='fight'; u.prevState='idle'; }
    else if (nodeHit && u.type==='worker'){ u.node=nodeHit; u.carryRes=NODE_DEFS[nodeHit.type].res; u.state='toNode'; }
    else { u.node = (u.type==='worker'&&nodeHit)?nodeHit:null;
           u.dest = wx + (i-(sel.length-1)/2)*22;     // fan out so they don't stack
           u.state = u.type==='worker' ? 'move':'amove'; }
    i++;
  }
  burst(wx, -6, 4, foe?'#ff8d84':'#9fe3ff');
  Sound.command();
});

function edgeScroll(dt){
  const m=state.mouse, W=cv.width, sp=620*dt;
  if (keys['a']||keys['arrowleft'])  state.camX-=sp;
  if (keys['d']||keys['arrowright']) state.camX+=sp;
  if (m.y>50 && m.y<cv.height-120){
    if (m.x<26) state.camX-=sp; else if (m.x>W-26) state.camX+=sp;
  }
  state.camX=clamp(state.camX,0,WORLD_W-W);
}

/* ============================ 11. RENDERING ============================= */
/* Side-view 2.5D: parallax sky & ridges behind, extruded buildings,
   drop shadows, a warm key light, and a foreground grass band that scrolls
   faster than the play layer to sell depth. */

// pre-generated mountain ridges (two parallax layers)
function makeRidge(n, amp, base){
  const a=new Float32Array(n), p=rand(0,6.28), q=rand(0,6.28);
  for (let i=0;i<n;i++) a[i]=base + amp*(Math.sin(i*0.09+p)*0.6+Math.sin(i*0.23+q)*0.4);
  return a;
}
const ridgeFar = makeRidge(240, 0.05, 0.46);
const ridgeMid = makeRidge(240, 0.07, 0.56);

function drawRidge(arr, par, col, H, W){
  ctx.fillStyle=col; ctx.beginPath();
  const off=state.camX*par;
  ctx.moveTo(0,H);
  for (let sx=0; sx<=W; sx+=16){
    const i=(((sx+off)/34)|0) % arr.length;
    ctx.lineTo(sx, arr[(i+arr.length)%arr.length]*H);
  }
  ctx.lineTo(W,H); ctx.closePath(); ctx.fill();
}

function box3d(x,y,w,h,d,col){       // extruded box: front + lit top + shaded side
  ctx.fillStyle=shade(col,0.55); ctx.beginPath();              // side
  ctx.moveTo(x+w,y); ctx.lineTo(x+w+d,y-d*0.62); ctx.lineTo(x+w+d,y+h-d*0.62); ctx.lineTo(x+w,y+h); ctx.fill();
  ctx.fillStyle=shade(col,1.32); ctx.beginPath();              // top
  ctx.moveTo(x,y); ctx.lineTo(x+d,y-d*0.62); ctx.lineTo(x+w+d,y-d*0.62); ctx.lineTo(x+w,y); ctx.fill();
  ctx.fillStyle=col; ctx.fillRect(x,y,w,h);                    // front
}
function shadow(sx,gy,w){ ctx.fillStyle='rgba(10,14,10,0.35)';
  ctx.beginPath(); ctx.ellipse(sx,gy+3,w,w*0.26,0,0,7); ctx.fill(); }
function hpBar(sx, top, w, frac, col){
  ctx.fillStyle='rgba(0,0,0,0.55)'; ctx.fillRect(sx-w/2, top, w, 4);
  ctx.fillStyle=col; ctx.fillRect(sx-w/2, top, w*clamp(frac,0,1), 4);
}

function drawNode(n, H){
  const sx=n.x-state.camX, gy=groundY(n.x,H);
  if (sx<-80||sx>cv.width+80) return;
  const f=clamp(n.amount/NODE_DEFS[n.type].amount,0.25,1);
  shadow(sx,gy,n.type==='tree'?16:18);
  if (n.type==='tree'){
    ctx.fillStyle='#5b3a1d'; ctx.fillRect(sx-3,gy-26*f-4,6,26*f+4);
    for (const [dy,r,c] of [[-22,17,'#1e4d28'],[-32,14,'#2a6b35'],[-41,10,'#3c8a47']]){
      ctx.fillStyle=c; ctx.beginPath();
      ctx.moveTo(sx,gy+dy*f-14*f); ctx.lineTo(sx-r*f,gy+dy*f+8); ctx.lineTo(sx+r*f,gy+dy*f+8); ctx.fill();
    }
  } else if (n.type==='rock'){
    ctx.fillStyle='#6e757c'; ctx.beginPath();
    ctx.moveTo(sx-18*f,gy); ctx.lineTo(sx-8*f,gy-20*f); ctx.lineTo(sx+6*f,gy-24*f);
    ctx.lineTo(sx+18*f,gy-6*f); ctx.lineTo(sx+14*f,gy); ctx.fill();
    ctx.fillStyle='#9aa2a9'; ctx.beginPath();
    ctx.moveTo(sx-8*f,gy-20*f); ctx.lineTo(sx+6*f,gy-24*f); ctx.lineTo(sx+2*f,gy-12*f); ctx.fill();
  } else if (n.type==='crystal'){
    const glow=0.5+0.5*Math.sin(state.t*2.4+n.x);
    ctx.save(); ctx.shadowColor='rgba(110,200,255,0.9)'; ctx.shadowBlur=10+8*glow;
    for (const [dx,h,c] of [[-9,18,'#3a6ed9'],[0,28,'#6fc8ff'],[9,16,'#4f8fe8']]){
      ctx.fillStyle=c; ctx.beginPath();
      ctx.moveTo(sx+dx,gy); ctx.lineTo(sx+dx-5,gy-h*f*0.55); ctx.lineTo(sx+dx,gy-h*f);
      ctx.lineTo(sx+dx+5,gy-h*f*0.55); ctx.fill();
    }
    ctx.restore();
  } else { // bush
    ctx.fillStyle='#2f6b33'; ctx.beginPath(); ctx.ellipse(sx,gy-9,16*f,11*f,0,0,7); ctx.fill();
    ctx.fillStyle='#c43b4e';
    for (let i=0;i<5;i++){ ctx.beginPath();
      ctx.arc(sx+Math.sin(i*2.1+n.x)*10*f, gy-9+Math.cos(i*1.7)*6*f, 2.2,0,7); ctx.fill(); }
  }
}

function drawBuilding(b, H){
  const d=BUILD_DEFS[b.type], sx=b.x-state.camX, gy=groundY(b.x,H);
  if (sx<-220||sx>cv.width+220) return;
  if (b.owner==='ai' && !expAt(b.x)) return;                 // never seen — hidden
  const dim = b.owner==='ai' && !visAt(b.x);                 // seen before, fogged now
  ctx.save(); if (dim) ctx.globalAlpha=0.55;
  const x=sx-d.w/2, y=gy-d.h, team=TEAM[b.owner];
  const rise = b.done?1:0.25+0.75*b.prog;                    // buildings grow up
  const h=d.h*rise, ty=gy-h;
  shadow(sx,gy,d.w*0.55);

  switch (b.type){
    case 'base':
      box3d(x,ty,d.w,h,d.depth,'#8b7355');
      box3d(x+d.w*0.28,ty-26*rise,d.w*0.44,26*rise,d.depth*0.7,'#9c8262'); // keep
      ctx.fillStyle='#4a3622'; ctx.fillRect(sx-13,gy-30*rise,26,30*rise);  // gate
      ctx.strokeStyle=team.col; ctx.lineWidth=2;                           // banner
      ctx.beginPath(); ctx.moveTo(sx,ty-26*rise); ctx.lineTo(sx,ty-52*rise); ctx.stroke();
      ctx.fillStyle=team.col; ctx.beginPath();
      ctx.moveTo(sx,ty-52*rise); ctx.lineTo(sx+26,ty-45*rise); ctx.lineTo(sx,ty-38*rise); ctx.fill();
      break;
    case 'house':
      box3d(x,ty,d.w,h,d.depth,'#a8845c');
      ctx.fillStyle=shade(team.dark,1.5); ctx.beginPath();                 // roof
      ctx.moveTo(x-6,ty); ctx.lineTo(sx,ty-22*rise); ctx.lineTo(x+d.w+6,ty); ctx.fill();
      ctx.fillStyle='#3d2c18'; ctx.fillRect(sx-7,gy-22*rise,14,22*rise);
      break;
    case 'farm':{
      box3d(x,ty,26,h,d.depth,'#9c7a4e');                                  // shed
      ctx.fillStyle='#6b4f2a'; ctx.fillRect(x+30,gy-6,d.w-30,6);           // soil
      ctx.strokeStyle='#d9b53c'; ctx.lineWidth=2;                          // crops
      for (let i=0;i<6;i++){ const cx=x+38+i*((d.w-44)/6);
        ctx.beginPath(); ctx.moveTo(cx,gy-4); ctx.lineTo(cx,gy-4-12*rise);
        ctx.lineTo(cx+4,gy-9-12*rise); ctx.stroke(); }
      break; }
    case 'mine':
      box3d(x,ty,d.w,h,d.depth,'#7d7468');
      ctx.fillStyle='#15110c'; ctx.beginPath();                            // tunnel
      ctx.arc(sx,gy,16*rise,Math.PI,0); ctx.fill();
      ctx.strokeStyle='#5b4a33'; ctx.lineWidth=4;
      ctx.strokeRect(sx-16*rise,gy-16*rise,32*rise,16*rise);
      break;
    case 'barracks':
      box3d(x,ty,d.w,h,d.depth,'#77614a');
      ctx.fillStyle=shade('#77614a',0.7); ctx.fillRect(x,ty,d.w,8);        // lintel
      ctx.fillStyle=team.col; ctx.fillRect(x+10,ty+12,12,h*0.5);           // banners
      ctx.fillRect(x+d.w-22,ty+12,12,h*0.5);
      ctx.fillStyle='#3d2c18'; ctx.fillRect(sx-11,gy-26*rise,22,26*rise);
      break;
    case 'factory':
      box3d(x,ty,d.w,h,d.depth,'#5d646e');
      box3d(x+d.w-26,ty-26*rise,14,26*rise,8,'#4a505a');                   // chimney
      ctx.fillStyle='#ff9d3c';                                            // furnace glow
      ctx.globalAlpha=(dim?0.3:0.6)+0.3*Math.sin(state.t*5);
      ctx.fillRect(sx-12,gy-18*rise,24,18*rise); ctx.globalAlpha=dim?0.55:1;
      break;
    case 'tower':
      box3d(x,ty,d.w,h,d.depth,'#8a8378');
      box3d(x-7,ty-12*rise,d.w+14,14*rise,d.depth,'#9b9489');              // crown
      ctx.fillStyle=team.col; ctx.fillRect(sx-2,ty-30*rise,3,18);
      break;
  }
  if (!b.done){                                       // scaffolding + progress
    ctx.strokeStyle='rgba(230,215,180,0.7)'; ctx.lineWidth=2;
    ctx.strokeRect(x-4,ty-6,d.w+8,h+6);
    ctx.beginPath(); ctx.moveTo(x-4,gy); ctx.lineTo(x+d.w+4,ty-6);
    ctx.moveTo(x+d.w+4,gy); ctx.lineTo(x-4,ty-6); ctx.stroke();
    hpBar(sx, ty-14, d.w*0.8, b.prog, '#ffd76e');
  }
  if (b.flash>0){ ctx.fillStyle=`rgba(255,255,255,${b.flash*4})`; ctx.fillRect(x,ty,d.w,h); }
  if (b.hp<b.maxHp || state.sel.includes(b))
    hpBar(sx, ty-8, d.w*0.8, b.hp/b.maxHp, b.owner==='player'?'#7fd66f':'#ff6b6b');
  if (state.sel.includes(b)){ ctx.strokeStyle='#9fe3ff'; ctx.lineWidth=2;
    ctx.strokeRect(x-5,ty-d.depth-5,d.w+d.depth+10,h+d.depth+10); }
  if (b.queue.length){                                // training progress
    const j=b.queue[0];
    hpBar(sx, ty-20, d.w*0.6, j.t/j.need, '#9fe3ff');
    ctx.fillStyle='#cfe9ff'; ctx.font='10px sans-serif'; ctx.textAlign='center';
    ctx.fillText(`${UNIT_DEFS[j.type].label} ×${b.queue.length}`, sx, ty-24);
  }
  ctx.restore();
}

function drawUnit(u, H){
  if (u.owner==='ai' && !visAt(u.x)) return;          // hidden in fog
  const sx=u.x-state.camX, gy=groundY(u.x,H);
  if (sx<-40||sx>cv.width+40) return;
  const team=TEAM[u.owner], moving=['move','amove','toNode','deposit'].includes(u.state);
  const leg=moving?Math.sin(u.walk)*4:0;
  shadow(sx,gy,9);
  if (state.sel.includes(u)){ ctx.strokeStyle='#9fe3ff'; ctx.lineWidth=2;
    ctx.beginPath(); ctx.ellipse(sx,gy+2,12,4.5,0,0,7); ctx.stroke(); }
  ctx.strokeStyle='#2a2118'; ctx.lineWidth=3; ctx.lineCap='round';        // legs
  ctx.beginPath(); ctx.moveTo(sx-2,gy-12); ctx.lineTo(sx-3+leg,gy);
  ctx.moveTo(sx+2,gy-12); ctx.lineTo(sx+3-leg,gy); ctx.stroke();
  const body = u.type==='worker'?'#c8a36a' : u.type==='soldier'?'#9aa3ad':'#7e9c6d';
  ctx.fillStyle=u.flash>0?'#ffffff':body;                                  // torso
  ctx.fillRect(sx-5,gy-24,10,13);
  ctx.fillStyle=team.col; ctx.fillRect(sx-5,gy-24,10,3.5);                 // team band
  ctx.fillStyle='#e7c9a2'; ctx.beginPath(); ctx.arc(sx,gy-29,4.5,0,7); ctx.fill();
  if (u.type==='soldier'){                                                  // helmet+sword+shield
    ctx.fillStyle='#76818c'; ctx.beginPath(); ctx.arc(sx,gy-30,4.8,Math.PI,0); ctx.fill();
    ctx.strokeStyle='#d7dde2'; ctx.lineWidth=2.4;
    const sw=u.state==='fight'&&u.cd>0.8?-0.9:0.5;
    ctx.beginPath(); ctx.moveTo(sx+6,gy-20); ctx.lineTo(sx+13,gy-26+sw*8); ctx.stroke();
    ctx.fillStyle=team.dark; ctx.beginPath(); ctx.arc(sx-7,gy-18,4.5,0,7); ctx.fill();
  } else if (u.type==='archer'){
    ctx.strokeStyle='#5b3a1d'; ctx.lineWidth=2;
    ctx.beginPath(); ctx.arc(sx+7,gy-20,7,-1.2,1.2); ctx.stroke();         // bow
    ctx.beginPath(); ctx.moveTo(sx+7+Math.cos(-1.2)*7,gy-20+Math.sin(-1.2)*7);
    ctx.lineTo(sx+7+Math.cos(1.2)*7,gy-20+Math.sin(1.2)*7); ctx.stroke();
  } else {                                                                  // worker hat + tool
    ctx.fillStyle='#d9b53c'; ctx.fillRect(sx-5,gy-33,10,2.5);
    if (u.state==='gather'){ ctx.strokeStyle='#8a6a3a'; ctx.lineWidth=2.4;
      const a=Math.sin(state.t*9+u.id)*0.8;
      ctx.beginPath(); ctx.moveTo(sx+5,gy-18); ctx.lineTo(sx+12,gy-24+a*6); ctx.stroke(); }
    if (u.carry>0){ const c={food:'#ffd76e',wood:'#a06a36',stone:'#aeb6bd',minerals:'#6fc8ff'}[u.carryRes];
      ctx.fillStyle=c||'#fff'; ctx.fillRect(sx-9,gy-22,5,5); }
  }
  if (u.hp<u.maxHp || state.sel.includes(u))
    hpBar(sx, gy-40, 22, u.hp/u.maxHp, u.owner==='player'?'#7fd66f':'#ff6b6b');
}

function draw(){
  const W=cv.width, H=cv.height;
  /* sky: warm dusk gradient + low sun = the key light of the whole scene */
  const sky=ctx.createLinearGradient(0,0,0,H*0.8);
  sky.addColorStop(0,'#1b2740'); sky.addColorStop(0.45,'#41486b');
  sky.addColorStop(0.78,'#b96b4a'); sky.addColorStop(1,'#e8a05c');
  ctx.fillStyle=sky; ctx.fillRect(0,0,W,H);
  const sunX=W*0.5-state.camX*0.06, sunY=H*0.46;
  const sun=ctx.createRadialGradient(sunX,sunY,8,sunX,sunY,H*0.55);
  sun.addColorStop(0,'rgba(255,214,140,0.95)'); sun.addColorStop(0.12,'rgba(255,190,110,0.55)');
  sun.addColorStop(1,'rgba(255,170,90,0)');
  ctx.fillStyle=sun; ctx.fillRect(0,0,W,H);
  /* parallax ridges — the "open world" rolls past at different speeds */
  drawRidge(ridgeFar,0.18,'rgba(52,54,92,0.9)',H,W);
  drawRidge(ridgeMid,0.42,'rgba(45,52,72,0.95)',H,W);

  /* play-layer terrain */
  const grad=ctx.createLinearGradient(0,H*0.5,0,H);
  grad.addColorStop(0,'#4d7a3a'); grad.addColorStop(0.25,'#3c6130');
  grad.addColorStop(0.55,'#4a3a26'); grad.addColorStop(1,'#241b12');
  ctx.fillStyle=grad; ctx.beginPath(); ctx.moveTo(0,H);
  for (let sx=0;sx<=W+G_STEP;sx+=G_STEP) ctx.lineTo(sx, groundY(state.camX+sx,H));
  ctx.lineTo(W,H); ctx.closePath(); ctx.fill();
  ctx.strokeStyle='rgba(140,200,110,0.5)'; ctx.lineWidth=3; ctx.beginPath();   // sunlit grass lip
  for (let sx=0;sx<=W+G_STEP;sx+=G_STEP){
    const y=groundY(state.camX+sx,H);
    sx===0?ctx.moveTo(sx,y):ctx.lineTo(sx,y);
  } ctx.stroke();

  /* entities */
  for (const n of state.nodes) if (n.amount>0) drawNode(n,H);
  for (const b of state.buildings) drawBuilding(b,H);
  for (const u of state.units) drawUnit(u,H);

  /* projectiles */
  for (const s of state.shots){
    const sx=s.x-state.camX, sy=groundY(s.x,H)+s.y;
    ctx.strokeStyle=s.owner==='player'?'#cfe9ff':'#ffc9a0'; ctx.lineWidth=2;
    ctx.beginPath(); ctx.moveTo(sx,sy); ctx.lineTo(sx-8,sy+2); ctx.stroke();
  }
  /* particles */
  for (const p of state.parts){
    const sx=p.x-state.camX, sy=groundY(p.x,H)+p.y;
    ctx.globalAlpha=clamp(p.life,0,1); ctx.fillStyle=p.col;
    ctx.fillRect(sx-2,sy-2,p.smoke?6:3.5,p.smoke?6:3.5);
  }
  ctx.globalAlpha=1;

  /* foreground grass band: faster parallax = depth in front of the action */
  ctx.fillStyle='rgba(20,28,16,0.55)';
  for (let sx=-20;sx<=W+20;sx+=14){
    const wx=state.camX*1.18+sx, y=groundY(clamp(state.camX+sx,0,WORLD_W),H);
    const hgt=8+6*Math.sin(wx*0.13);
    ctx.fillRect(sx, y+H*0.06, 4, hgt);
  }

  /* fog of war */
  for (let i=((state.camX/FOG_RES)|0)-1; i<=((state.camX+W)/FOG_RES|0)+1; i++){
    if (i<0||i>=state.fogExp.length) continue;
    const a = !state.fogExp[i]?0.86 : !state.fogVis[i]?0.42 : 0;
    if (a>0){ ctx.fillStyle=`rgba(8,11,18,${a})`;
      ctx.fillRect(i*FOG_RES-state.camX,0,FOG_RES+1,H); }
  }

  /* building placement ghost */
  if (state.placing){
    const d=BUILD_DEFS[state.placing], wx=state.mouse.wx, gy=groundY(wx,H);
    const ok=placeOK('player',state.placing,wx) && canAfford('player',d.cost);
    ctx.globalAlpha=0.55;
    box3d(wx-d.w/2, gy-d.h, d.w, d.h, d.depth, ok?'#5ea662':'#a65454');
    ctx.globalAlpha=1;
    ctx.strokeStyle=ok?'#7fd66f':'#ff6b6b'; ctx.setLineDash([6,4]);
    ctx.strokeRect(wx-d.w/2-4, gy-d.h-d.depth-4, d.w+d.depth+8, d.h+d.depth+8);
    ctx.setLineDash([]);
  }
  /* selection marquee */
  if (state.mouse.box){
    const b=state.mouse.box;
    ctx.strokeStyle='rgba(159,227,255,0.9)'; ctx.fillStyle='rgba(159,227,255,0.12)';
    ctx.lineWidth=1.5;
    ctx.fillRect(b.x0,b.y0,b.x1-b.x0,b.y1-b.y0); ctx.strokeRect(b.x0,b.y0,b.x1-b.x0,b.y1-b.y0);
  }
  /* vignette pulls the eye to the center like a lens */
  const vg=ctx.createRadialGradient(W/2,H/2,H*0.45,W/2,H/2,H*0.95);
  vg.addColorStop(0,'rgba(0,0,0,0)'); vg.addColorStop(1,'rgba(5,8,14,0.5)');
  ctx.fillStyle=vg; ctx.fillRect(0,0,W,H);
}

/* ============================ 12. MINIMAP / UI ========================== */
const mm=document.getElementById('minimap'), mctx=mm.getContext('2d');
function drawMinimap(){
  const W=mm.width, H=mm.height, k=W/WORLD_W;
  mctx.fillStyle='#0a0e13'; mctx.fillRect(0,0,W,H);
  mctx.strokeStyle='#3c6130'; mctx.lineWidth=2; mctx.beginPath();          // terrain line
  for (let x=0;x<WORLD_W;x+=64){ const y=H*0.25+gh[(x/G_STEP)|0]*H*0.5;
    x===0?mctx.moveTo(x*k,y):mctx.lineTo(x*k,y); }
  mctx.stroke();
  for (const n of state.nodes){ if (n.amount<=0||!state.fogExp[(n.x/FOG_RES)|0]) continue;
    mctx.fillStyle={tree:'#2a6b35',rock:'#9aa2a9',crystal:'#6fc8ff',bush:'#c43b4e'}[n.type];
    mctx.fillRect(n.x*k-1, H*0.55, 2, 4); }
  for (const b of state.buildings){
    if (b.owner==='ai' && !state.fogExp[(b.x/FOG_RES)|0]) continue;
    mctx.fillStyle=TEAM[b.owner].col;
    const w=Math.max(3,BUILD_DEFS[b.type].w*k);
    mctx.fillRect(b.x*k-w/2, b.type==='base'?H*0.34:H*0.42, w, b.type==='base'?14:8); }
  for (const u of state.units){
    if (u.owner==='ai' && !state.fogVis[(u.x/FOG_RES)|0]) continue;
    mctx.fillStyle=TEAM[u.owner].col; mctx.fillRect(u.x*k-1, H*0.66, 2.4, 5); }
  for (let i=0;i<state.fogExp.length;i++) if (!state.fogExp[i]){          // fog shroud
    mctx.fillStyle='rgba(5,8,14,0.8)'; mctx.fillRect(i*FOG_RES*k,0,FOG_RES*k+0.5,H); }
  mctx.strokeStyle='#e8e2d4'; mctx.lineWidth=1;                            // camera frame
  mctx.strokeRect(state.camX*k, 2, cv.width*k, H-4);
}
function mmJump(e){ const r=mm.getBoundingClientRect();
  state.camX=clamp((e.clientX-r.left)/r.width*WORLD_W - cv.width/2, 0, WORLD_W-cv.width); }
mm.addEventListener('mousedown', e=>{ mmJump(e);
  const mv=ev=>mmJump(ev), up=()=>{removeEventListener('mousemove',mv);removeEventListener('mouseup',up);};
  addEventListener('mousemove',mv); addEventListener('mouseup',up); });

/* ---- HUD wiring ---- */
const $=id=>document.getElementById(id);
function log(text, kind){
  const el=document.createElement('div'); el.className='msg'+(kind?' '+kind:'');
  el.textContent=text; $('log').prepend(el);
  setTimeout(()=>el.remove(), 6100);
  while ($('log').children.length>5) $('log').lastChild.remove();
}
let uiT=0;
function updateUI(dt){
  uiT+=dt; if (uiT<0.2) return; uiT=0;
  const r=players.player.res;
  $('r-food').textContent=r.food|0;  $('r-wood').textContent=r.wood|0;
  $('r-stone').textContent=r.stone|0; $('r-min').textContent=r.minerals|0;
  $('r-pop').textContent=`${popOf('player')}/${popCap('player')}`;
  const dots=clamp(Math.round((AI.intensity-0.55)/(1.8-0.55)*4)+1,1,5);
  $('r-threat').textContent='●'.repeat(dots)+'○'.repeat(5-dots);
  $('lv-weapons').textContent=players.player.up.weapons;
  $('lv-armor').textContent=players.player.up.armor;

  // button availability
  const hasBarracks=state.buildings.some(b=>b.owner==='player'&&b.type==='barracks'&&b.done);
  const hasFactory =state.buildings.some(b=>b.owner==='player'&&b.type==='factory'&&b.done);
  for (const btn of document.querySelectorAll('button.cmd')){
    const act=btn.dataset.act; let en=true;
    if (act==='train-worker') en=canAfford('player',UNIT_DEFS.worker.cost);
    if (act==='train-soldier') en=hasBarracks&&canAfford('player',UNIT_DEFS.soldier.cost);
    if (act==='train-archer')  en=hasBarracks&&canAfford('player',UNIT_DEFS.archer.cost);
    if (act.startsWith('build-')) en=canAfford('player',BUILD_DEFS[act.slice(6)].cost);
    if (act==='up-weapons') en=hasFactory&&players.player.up.weapons<3
        &&canAfford('player',UPGRADES.weapons.cost(players.player.up.weapons));
    if (act==='up-armor')   en=hasFactory&&players.player.up.armor<3
        &&canAfford('player',UPGRADES.armor.cost(players.player.up.armor));
    btn.disabled=!en;
    btn.classList.toggle('active', act==='build-'+state.placing);
  }
  // selection readout
  if (!state.sel.length){
    $('sel-title').textContent='Nothing selected';
    $('sel-info').textContent='Drag to select units. Right-click to command.';
  } else if (state.sel[0].type in BUILD_DEFS){
    const b=state.sel[0], d=BUILD_DEFS[b.type];
    $('sel-title').textContent=d.label;
    $('sel-info').textContent=`HP ${b.hp|0}/${d.hp}`+(b.done?'':`  (building ${(b.prog*100)|0}%)`)
      +(b.queue.length?`\nTraining: ${b.queue.map(q=>UNIT_DEFS[q.type].label).join(', ')}`:'');
  } else {
    const c={}; let hp=0,mx=0;
    for (const u of state.sel){ c[u.type]=(c[u.type]||0)+1; hp+=u.hp; mx+=u.maxHp; }
    $('sel-title').textContent=Object.entries(c).map(([t,n])=>`${n}× ${UNIT_DEFS[t].label}`).join('  ');
    $('sel-info').textContent=`Combined HP ${hp|0}/${mx|0}\nRight-click: move • gather • attack`;
  }
}
document.querySelectorAll('button.cmd').forEach(btn=>{
  btn.addEventListener('click', ()=>{
    const act=btn.dataset.act;
    if (act.startsWith('train-')){
      const t=act.slice(6);
      if (t!=='worker' && !state.buildings.some(b=>b.owner==='player'&&b.type==='barracks'&&b.done))
        return log('Build a Barracks to train fighters.','warn');
      if (!tryTrain('player',t)) log('Cannot train — check food, minerals and population cap.','warn');
    }
    else if (act.startsWith('build-')) state.placing = state.placing===act.slice(6)?null:act.slice(6);
    else if (act==='up-weapons') tryUpgrade('player','weapons');
    else if (act==='up-armor')   tryUpgrade('player','armor');
  });
});
function togglePause(){ state.paused=!state.paused;
  $('btn-pause').textContent=state.paused?'▶':'⏸';
  log(state.paused?'Paused.':'Resumed.'); }
$('btn-pause').addEventListener('click', togglePause);
$('btn-help').addEventListener('click', ()=>{ $('help').classList.remove('hidden'); state.paused=true; });
const helpHidden=()=> $('help').classList.contains('hidden');
$('btn-start').addEventListener('click', ()=>{
  $('help').classList.add('hidden'); state.paused=false; $('btn-pause').textContent='⏸';
  Sound.select();
});

function endGame(winner){
  if (state.over) return;
  state.over=winner;
  const win=winner==='player';
  $('end-title').textContent = win?'VICTORY':'DEFEAT';
  $('end-title').className   = win?'win':'lose';
  $('end-text').textContent  = win
    ? `The enemy Town Hall lies in ruins after ${(state.t/60)|0} minutes of war. The valley is yours.`
    : 'Your Town Hall has fallen. The valley belongs to the enemy warlord... for now.';
  $('endscreen').classList.remove('hidden');
  win?Sound.win():Sound.lose();
}

/* ============================ 13. MAIN LOOP ============================= */
function setupWorld(){
  // bases & starting crews
  makeBuilding('player','base',BASE_X_P,true);
  makeBuilding('ai','base',BASE_X_A,true);
  for (let i=0;i<3;i++){
    const w=makeUnit('player','worker',BASE_X_P+100+i*26);
    const a=makeUnit('ai','worker',BASE_X_A-100-i*26);
    a.node=null; // AI tick assigns work
  }
  // resource nodes — mirrored-ish so both sides have a fair frontier
  const N=(type,x)=>state.nodes.push({id:nid(),type,x,amount:NODE_DEFS[type].amount});
  const forest=(x,n)=>{ for(let i=0;i<n;i++) N('tree', x+i*46+rand(-14,14)); };
  forest(BASE_X_P+330,5); forest(BASE_X_A-330-5*46,5);            // home woods
  forest(1450,6); forest(WORLD_W-1450-6*46,6);                    // frontier woods
  forest(WORLD_W/2-160,7);                                        // contested heartwood
  for (const x of [BASE_X_P+240, 1750, 2750, WORLD_W-2750, WORLD_W-1750, BASE_X_A-240])
    { N('rock',x); N('rock',x+52); }
  for (const x of [1150, WORLD_W/2+220, WORLD_W-1150])            // crystal seams
    { N('crystal',x); N('crystal',x+44); N('crystal',x+88); }
  for (const x of [BASE_X_P-180, BASE_X_P+170, WORLD_W/2-420, WORLD_W/2+460,
                   BASE_X_A-170, BASE_X_A+180]) N('bush',x);

  state.camX=clamp(BASE_X_P-cv.width/2,0,WORLD_W-cv.width);
  // give the player's starting workers a job hint
  for (const u of state.units) if (u.owner==='player'){
    u.node=nearestNode(u.x,'tree'); if (u.node) u.state='toNode';
  }
  log('Welcome, Commander. Gather wood, raise farms, and march east.','good');
  log('Tip: train Workers first — your economy wins wars before swords do.');
}

let last=performance.now();
function frame(now){
  const dt=Math.min(0.05,(now-last)/1000); last=now;
  if (!state.paused && !state.over){
    state.t+=dt;
    edgeScroll(dt);
    for (const u of [...state.units]) updateUnit(u,dt);
    for (const b of [...state.buildings]) updateBuilding(b,dt);
    updateShots(dt,cv.height);
    updateParts(dt);
    AI.update(dt);
    updateFog(dt);
  } else if (!state.over){ edgeScroll(dt); }
  draw();
  drawMinimap();
  updateUI(dt);
  requestAnimationFrame(frame);
}
setupWorld();
updateFog(1);
requestAnimationFrame(frame);

// small debug handle — handy for testing & modding in the console
window.EMBERFALL = { state, players, AI, tryTrain, tryBuild, tryUpgrade };

})();
