/**
 * PitchSide football simulation core.
 *
 * Deterministic, framework-independent match rules. UI components should send
 * player intents to this module and render the returned state; they should not
 * duplicate probability, ball-flight, or AI rules.
 */

export type Vec2 = { x: number; y: number }
export type TeamSide = "home" | "away"
export type ActionKind = "pass" | "through-ball" | "cross" | "shot" | "tackle" | "intercept" | "dribble" | "clear"
export type PlayerRole =
  | "keeper" | "centre-back" | "fullback" | "wingback"
  | "defensive-midfielder" | "central-midfielder" | "playmaker"
  | "winger" | "attacking-midfielder" | "striker"

export type PlayerAttributes = {
  pace: number
  passing: number
  shooting: number
  dribbling: number
  defending: number
  strength: number
  stamina: number
  positioning: number
  reactions: number
  handling?: number
}

export type EnginePlayer = {
  id: string
  team: TeamSide
  role: PlayerRole
  position: Vec2
  velocity: Vec2
  attributes: PlayerAttributes
  energy: number
  injured?: boolean
  sentOff?: boolean
}

export type BallState = {
  position: Vec2
  velocity: Vec2
  height: number
  ownerId: string | null
  lastTouchTeam: TeamSide | null
  flight: "ground" | "rolling" | "airborne"
  spin: number
}

export type TeamTactics = {
  style: "possession" | "press" | "counter" | "low-block" | "direct"
  width: number
  tempo: number
  defensiveLine: number
  aggression: number
}

export type MatchState = {
  players: EnginePlayer[]
  ball: BallState
  score: { home: number; away: number }
  seconds: number
  phase: "kickoff" | "playing" | "goal" | "halftime" | "fulltime"
  possession: TeamSide | null
  homeTactics: TeamTactics
  awayTactics: TeamTactics
  events: MatchEvent[]
}

export type MatchEvent = {
  id: string
  type: "pass" | "shot" | "goal" | "save" | "tackle" | "foul" | "injury" | "interception" | "turnover"
  team: TeamSide
  playerId?: string
  targetId?: string
  minute: number
  detail: string
}

export type ActionResult<T> = { ok: true; state: T; quality: number; message: string } | { ok: false; state: T; quality: 0; message: string }

const clamp = (n: number, min = 0, max = 100) => Math.max(min, Math.min(max, n))
const distance = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y)
const normalize = (v: Vec2): Vec2 => {
  const length = Math.hypot(v.x, v.y) || 1
  return { x: v.x / length, y: v.y / length }
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const opposite = (team: TeamSide): TeamSide => team === "home" ? "away" : "home"
const active = (p: EnginePlayer) => !p.injured && !p.sentOff
const attr = (p: EnginePlayer, key: keyof PlayerAttributes) => clamp(p.attributes[key] ?? 50)
const energyFactor = (p: EnginePlayer) => 0.68 + clamp(p.energy) / 312.5

export const DEFAULT_TACTICS: TeamTactics = {
  style: "possession", width: 1, tempo: 1, defensiveLine: 0, aggression: 0.5,
}

export function createBall(position: Vec2 = { x: 50, y: 50 }): BallState {
  return { position: { ...position }, velocity: { x: 0, y: 0 }, height: 0, ownerId: null, lastTouchTeam: null, flight: "ground", spin: 0 }
}

export function createMatchState(players: EnginePlayer[], homeTactics = DEFAULT_TACTICS, awayTactics = DEFAULT_TACTICS): MatchState {
  return {
    players: players.map(p => ({ ...p, position: { ...p.position }, velocity: { ...p.velocity } })),
    ball: createBall(), score: { home: 0, away: 0 }, seconds: 0, phase: "kickoff",
    possession: null, homeTactics: { ...homeTactics }, awayTactics: { ...awayTactics }, events: [],
  }
}

function event(state: MatchState, value: Omit<MatchEvent, "id" | "minute">): MatchState {
  const item: MatchEvent = { ...value, id: `evt-${state.seconds}-${state.events.length}`, minute: Math.floor(state.seconds / 60) }
  return { ...state, events: [...state.events.slice(-99), item] }
}

export function findPlayer(state: MatchState, id: string): EnginePlayer | undefined {
  return state.players.find(p => p.id === id)
}

export function nearestOpponent(state: MatchState, player: EnginePlayer, point = player.position): EnginePlayer | undefined {
  return state.players.filter(p => p.team !== player.team && active(p))
    .sort((a, b) => distance(a.position, point) - distance(b.position, point))[0]
}

function pressureAt(state: MatchState, player: EnginePlayer, radius = 12): number {
  return state.players.filter(p => p.team !== player.team && active(p))
    .reduce((sum, p) => {
      const d = distance(p.position, player.position)
      return sum + (d < radius ? (radius - d) / radius * attr(p, "defending") * 0.42 : 0)
    }, 0)
}

function actionQuality(skill: number, pressure: number, energy: number, randomness: number): number {
  return clamp(skill * 0.72 + energy * 0.12 + randomness * 16 - pressure * 0.32)
}

/** Send a grounded pass or a lifted through-ball toward a teammate. */
export function executePass(state: MatchState, passerId: string, targetId: string, kind: "pass" | "through-ball" | "cross" = "pass", randomness = 0.5): ActionResult<MatchState> {
  const passer = findPlayer(state, passerId)
  const target = findPlayer(state, targetId)
  if (!passer || !target || !active(passer) || !active(target) || passer.team !== target.team)
    return { ok: false, state, quality: 0, message: "Choose an available teammate." }
  if (state.ball.ownerId !== passerId) return { ok: false, state, quality: 0, message: "Your player does not have the ball." }

  const pressure = pressureAt(state, passer)
  const skill = attr(passer, "passing") * energyFactor(passer)
  const quality = actionQuality(skill, pressure, passer.energy, randomness)
  const lead = kind === "through-ball" ? 0.24 + attr(target, "pace") / 500 : 0
  const direction = normalize({ x: target.position.x - passer.position.x, y: target.position.y - passer.position.y })
  const targetPoint = { x: clamp(target.position.x + direction.x * lead * 10, 0, 100), y: clamp(target.position.y + direction.y * lead * 10, 0, 100) }
  const accuracy = quality / 100
  const error = (100 - quality) * 0.075
  const aim = { x: lerp(passer.position.x, targetPoint.x, accuracy) + (randomness - 0.5) * error, y: lerp(passer.position.y, targetPoint.y, accuracy) + (0.5 - randomness) * error }
  const distanceToTarget = distance(passer.position, aim)
  const speed = clamp(4.5 + attr(passer, "passing") / 24, 4.5, 9)
  const nextBall: BallState = {
    ...state.ball, ownerId: null, position: { ...passer.position },
    velocity: { x: normalize({ x: aim.x - passer.position.x, y: aim.y - passer.position.y }).x * speed, y: normalize({ x: aim.x - passer.position.x, y: aim.y - passer.position.y }).y * speed },
    height: kind === "cross" ? 2.5 : kind === "through-ball" ? 0.7 : 0,
    flight: kind === "cross" ? "airborne" : "rolling", lastTouchTeam: passer.team,
    spin: kind === "cross" ? 0.08 : 0,
  }
  const next = event({ ...state, ball: nextBall, possession: null }, { type: "pass", team: passer.team, playerId: passer.id, targetId, detail: kind })
  return { ok: true, state: next, quality, message: quality > 72 ? "Accurate delivery." : "The pass is vulnerable to interception." }
}

/** Resolve a shot using shooting skill, angle, distance, pressure and keeper ability. */
export function executeShot(state: MatchState, shooterId: string, target: Vec2, randomness = 0.5): ActionResult<MatchState> {
  const shooter = findPlayer(state, shooterId)
  if (!shooter || !active(shooter) || state.ball.ownerId !== shooterId)
    return { ok: false, state, quality: 0, message: "The shooter must control the ball." }
  const goal = shooter.team === "home" ? { x: 50, y: 0 } : { x: 50, y: 100 }
  const shotDistance = distance(shooter.position, goal)
  const anglePenalty = Math.abs(target.x - 50) * 0.55
  const pressure = pressureAt(state, shooter, 10)
  const rangePenalty = Math.max(0, shotDistance - 18) * 1.35
  const quality = clamp(attr(shooter, "shooting") * energyFactor(shooter) - pressure * 0.38 - rangePenalty - anglePenalty + (randomness - 0.5) * 18)
  const aim = { x: clamp(target.x + (0.5 - randomness) * (100 - quality) * 0.09, 3, 97), y: goal.y }
  const direction = normalize({ x: aim.x - shooter.position.x, y: aim.y - shooter.position.y })
  const speed = clamp(7 + attr(shooter, "shooting") / 16, 7, 13)
  const nextBall: BallState = { ...state.ball, position: { ...shooter.position }, velocity: { x: direction.x * speed, y: direction.y * speed }, height: 0.3 + (1 - quality / 100) * 1.5, ownerId: null, flight: "airborne", lastTouchTeam: shooter.team }
  const next = event({ ...state, ball: nextBall, possession: null }, { type: "shot", team: shooter.team, playerId: shooter.id, detail: `Shot quality ${Math.round(quality)}` })
  return { ok: true, state: next, quality, message: quality > 70 ? "A dangerous effort!" : "The shot lacks precision." }
}

/** Contest the ball. A mistimed or weak tackle can produce a foul. */
export function executeTackle(state: MatchState, tacklerId: string, carrierId: string, randomness = 0.5): ActionResult<MatchState> {
  const tackler = findPlayer(state, tacklerId)
  const carrier = findPlayer(state, carrierId)
  if (!tackler || !carrier || tackler.team === carrier.team || !active(tackler) || !active(carrier))
    return { ok: false, state, quality: 0, message: "Invalid tackle target." }
  if (distance(tackler.position, carrier.position) > 9)
    return { ok: false, state, quality: 0, message: "Move closer before tackling." }
  const quality = clamp(attr(tackler, "defending") * 0.58 + attr(tackler, "strength") * 0.2 + attr(tackler, "reactions") * 0.22 - (100 - carrier.attributes.dribbling) * 0.18 + (randomness - 0.5) * 20)
  const foulChance = clamp(30 + (0.5 - randomness) * 45 + (100 - quality) * 0.22, 5, 65)
  if (quality < 34 && randomness * 100 < foulChance) {
    const foulState = event(state, { type: "foul", team: tackler.team, playerId: tackler.id, targetId: carrier.id, detail: "Late challenge" })
    return { ok: false, state: foulState, quality, message: "Foul. The referee stops play." }
  }
  if (quality > 48) {
    const ball = { ...state.ball, ownerId: tackler.id, position: { ...tackler.position }, velocity: { x: 0, y: 0 }, height: 0, flight: "ground" as const, lastTouchTeam: tackler.team }
    const next = event({ ...state, ball, possession: tackler.team }, { type: "tackle", team: tackler.team, playerId: tackler.id, targetId: carrier.id, detail: "Clean tackle" })
    return { ok: true, state: next, quality, message: "Clean tackle. Possession won." }
  }
  const loose = { ...state.ball, ownerId: null, position: { ...carrier.position }, velocity: { x: (randomness - 0.5) * 3, y: (0.5 - randomness) * 3 }, flight: "rolling" as const }
  const next = event({ ...state, ball: loose, possession: null }, { type: "turnover", team: tackler.team, playerId: tackler.id, targetId: carrier.id, detail: "Ball knocked loose" })
  return { ok: true, state: next, quality, message: "The ball is loose." }
}

/** Decide what a CPU-controlled player should do from the live match context. */
export function chooseAIAction(state: MatchState, playerId: string, randomness = 0.5): { action: ActionKind; targetId?: string; target?: Vec2; urgency: number } {
  const player = findPlayer(state, playerId)
  if (!player || !active(player)) return { action: "clear", urgency: 0 }
  const tactics = player.team === "home" ? state.homeTactics : state.awayTactics
  const opponents = state.players.filter(p => p.team !== player.team && active(p))
  const teammates = state.players.filter(p => p.team === player.team && p.id !== player.id && active(p))
  const carrier = state.ball.ownerId ? findPlayer(state, state.ball.ownerId) : undefined
  const ownPossession = carrier?.team === player.team
  const danger = player.team === "home" ? player.position.y < 28 : player.position.y > 72

  if (carrier && carrier.team !== player.team) {
    const d = distance(player.position, carrier.position)
    if (d < 8 && attr(player, "defending") + randomness * 12 > 52)
      return { action: "tackle", targetId: carrier.id, urgency: 0.95 }
    const support = teammates.filter(p => p.role === "centre-back" || p.role === "defensive-midfielder")
    const mark = [...opponents].sort((a, b) => distance(a.position, carrier.position) - distance(b.position, carrier.position))[0]
    const target = tactics.style === "press" ? carrier.position : mark?.position ?? carrier.position
    return { action: "intercept", target, urgency: tactics.style === "press" ? 0.9 : danger ? 0.78 : 0.48 }
  }

  if (ownPossession && carrier?.id === player.id) {
    const goalY = player.team === "home" ? 0 : 100
    const goalDistance = distance(player.position, { x: 50, y: goalY })
    const nearest = opponents.sort((a, b) => distance(a.position, player.position) - distance(b.position, player.position))[0]
    if (goalDistance < 31 && attr(player, "shooting") > 55 && (!nearest || distance(nearest.position, player.position) > 5))
      return { action: "shot", target: { x: 50 + (randomness - 0.5) * 18, y: goalY }, urgency: 0.9 }
    const forward = teammates.filter(p => player.team === "home" ? p.position.y < player.position.y - 4 : p.position.y > player.position.y + 4)
    const receiver = forward.sort((a, b) => attr(b, "positioning") + attr(b, "pace") - attr(a, "positioning") - attr(a, "pace"))[0]
    if (receiver && (tactics.style === "counter" || pressureAt(state, player) > 24))
      return { action: "through-ball", targetId: receiver.id, urgency: 0.85 }
    if (receiver && randomness > 0.28) return { action: "pass", targetId: receiver.id, urgency: 0.62 }
    return { action: "dribble", target: nearest ? nearest.position : { x: 50, y: goalY }, urgency: 0.5 }
  }

  const support = teammates.sort((a, b) => distance(a.position, state.ball.position) - distance(b.position, state.ball.position))[0]
  if (!carrier && distance(player.position, state.ball.position) < 7)
    return { action: "intercept", target: state.ball.position, urgency: 0.9 }
  if (ownPossession && support) {
    const forward = player.team === "home" ? player.position.y - state.ball.position.y : state.ball.position.y - player.position.y
    return { action: forward > 0 ? "dribble" : "intercept", target: state.ball.position, urgency: 0.55 }
  }
  return { action: "intercept", target: state.ball.position, urgency: danger ? 0.82 : 0.58 }
}

/** Advance ball motion, apply friction/gravity, and resolve player control or a goal. */
export function tickBall(state: MatchState, deltaSeconds = 1 / 30): MatchState {
  if (state.phase !== "playing" || state.ball.ownerId) return state
  const dt = Math.max(0, Math.min(deltaSeconds, 0.1))
  const b = state.ball
  const position = { x: b.position.x + b.velocity.x * dt, y: b.position.y + b.velocity.y * dt }
  const velocity = { x: b.velocity.x * Math.pow(0.985, dt * 30), y: b.velocity.y * Math.pow(0.985, dt * 30) }
  const height = Math.max(0, b.height - dt * 2.8)
  const nextBall: BallState = { ...b, position, velocity, height, flight: height > 0.08 ? "airborne" : "rolling" }

  const goalCrossed = position.y <= 0 || position.y >= 100
  if (goalCrossed && position.x >= 42 && position.x <= 58 && height < 2.6) {
    const scoringTeam = position.y <= 0 ? "home" : "away"
    const score = { ...state.score, [scoringTeam]: state.score[scoringTeam] + 1 }
    const goalState = event({ ...state, ball: createBall(), score, phase: "goal", possession: null }, { type: "goal", team: scoringTeam, detail: "Goal!" })
    return goalState
  }

  if (position.x < 0 || position.x > 100 || position.y < 0 || position.y > 100) {
    return { ...state, ball: { ...nextBall, position: { x: clamp(position.x), y: clamp(position.y) }, velocity: { x: 0, y: 0 }, ownerId: null } }
  }

  const nearest = state.players.filter(active).map(p => ({ p, d: distance(p.position, position) })).sort((a, b) => a.d - b.d)[0]
  if (nearest && nearest.d < (height > 1 ? 2.5 : 4.2) && height < 3.5) {
    const control = attr(nearest.p, "reactions") * energyFactor(nearest.p) + attr(nearest.p, "handling") * 0.15
    if (control > 36) {
      const controlled = { ...state, ball: { ...nextBall, position: { ...nearest.p.position }, velocity: { x: 0, y: 0 }, height: 0, ownerId: nearest.p.id, flight: "ground" as const }, possession: nearest.p.team }
      return event(controlled, { type: "interception", team: nearest.p.team, playerId: nearest.p.id, detail: "Ball controlled" })
    }
  }
  return { ...state, ball: nextBall }
}

/** Drain energy by role, tactical intensity and movement; never go below zero. */
export function drainStamina(player: EnginePlayer, seconds: number, tactics: TeamTactics, sprinting = false): EnginePlayer {
  const roleMultiplier = player.role === "winger" || player.role === "fullback" || player.role === "wingback" ? 1.18 : player.role === "keeper" ? 0.55 : 1
  const intensity = tactics.style === "press" ? 1.35 : tactics.style === "low-block" ? 0.82 : 1
  const drain = seconds * (sprinting ? 0.11 : 0.045) * roleMultiplier * intensity
  return { ...player, energy: clamp(player.energy - drain) }
}

/** Replace an unavailable player without changing the team's player count. */
export function substitutePlayer(players: EnginePlayer[], outgoingId: string, incoming: EnginePlayer): EnginePlayer[] {
  const index = players.findIndex(p => p.id === outgoingId)
  if (index < 0) return players
  const outgoing = players[index]
  if (incoming.team !== outgoing.team || players.some(p => p.id === incoming.id)) return players
  const next = [...players]
  next[index] = { ...incoming, position: { ...outgoing.position }, velocity: { x: 0, y: 0 } }
  return next
}

/** Finish a half or match and expose a stable result object for progression code. */
export function finishMatch(state: MatchState): MatchState {
  return { ...state, phase: "fulltime", ball: { ...state.ball, velocity: { x: 0, y: 0 } } }
}

export function matchResult(state: MatchState): { home: number; away: number; winner: TeamSide | "draw" } {
  return { ...state.score, winner: state.score.home === state.score.away ? "draw" : state.score.home > state.score.away ? "home" : "away" }
}

/** Build a compact, serializable snapshot for replay/debugging. */
export function snapshotMatch(state: MatchState) {
  return {
    seconds: state.seconds, phase: state.phase, score: { ...state.score },
    possession: state.possession, ball: { ...state.ball },
    players: state.players.map(p => ({ id: p.id, team: p.team, position: { ...p.position }, energy: Math.round(p.energy), injured: !!p.injured, sentOff: !!p.sentOff })),
    events: state.events.slice(-30),
  }
}
