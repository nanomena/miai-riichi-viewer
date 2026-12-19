// Generated from miai/riichi/contract.json by miai/server/contract_ts.py; do not edit by hand.

export const FIELD_CONSTRAINTS = {"DispatchRequest": {"count": {"maximum": 3.0, "minimum": 1.0}, "room": {"pattern": "^[1-7][0-9]{3}$"}}, "EditCheck": {"events": {"maxItems": 190, "minItems": 3}, "seat": {"maximum": 3.0, "minimum": 0.0}}, "EditRequest": {"events": {"maxItems": 190, "minItems": 3}, "focus": {"minimum": 0.0}, "names": {"maxItems": 4, "minItems": 3}, "results": {"maxItems": 64}, "seat": {"maximum": 3.0, "minimum": 0.0}}, "ReportRequest": {"page": {"pattern": "^/[A-Za-z0-9/_-]{0,63}$"}}, "ReviewRequest": {"seat": {"maximum": 3.0, "minimum": 0.0}}} as const;
export const PLAYER_ERROR_CODES = ["room_not_found", "invalid_token", "invalid_request", "service_unavailable", "internal_error", "not_authorized", "room_not_invitable", "seat_taken", "round_not_finished", "hand_not_found", "link_unrecognized", "log_not_found", "log_fetch_failed", "log_fetch_busy", "log_fetch_quota", "link_limit", "log_unreadable", "log_too_long", "log_unsupported", "review_mode_mismatch", "log_no_red_fives", "log_negative_scores", "log_kuikae", "log_outside_our_rules", "log_missing_information", "log_hand_not_rebuilt", "log_ambiguous_record", "review_not_found", "review_queue_full", "review_limit", "review_failed", "human_check_failed", "tables_full", "seat_limit", "branch_unavailable", "game_not_finished", "report_limit", "dispatch_not_found", "evaluation_not_found", "move_stale", "not_your_turn", "move_illegal", "hand_over", "table_waiting", "game_not_started", "move_failed", "page_outdated"] as const;
export const REPORT_PAGE_PATTERN = "^/[A-Za-z0-9/_-]{0,63}$" as const;
export const REVIEW_MODES = {"3": ["first", "balanced", "avoid_third"], "4": ["first", "balanced", "avoid_fourth", "human"]} as const;

export interface Action_LiveMove_ {
  type: "action";
  action: LiveMove;
  decision_key: string;
  submission: string;
}

export type BotMode = ReviewMode | "custom";

export type BranchBelief = "recorded-draws" | "recorded-wall";

export interface BranchRequest {
  at: number;
  belief: BranchBelief;
}

export interface ByWhom {
  people: number;
  scripts: number;
}

export interface CallsHour {
  t: number;
  calls: number;
}

export interface CheckedEdit {
  conflict: EditConflict | null;
}

export interface CompletedField {
  at: number;
  field: string;
  slot?: number;
}

export interface Completion {
  belief: string;
  fields: CompletedField[];
}

export interface Count {
  count: number;
}

export interface DayReviews {
  count: number;
  scripts: number;
  by_source: Record<string, number>;
  wait: ReviewSeconds | null;
  seconds: ReviewSeconds | null;
  agreement: Spread | null;
  bad_rate: Spread | null;
}

export type Dispatch = DispatchJoining | DispatchWaiting | DispatchPlaying | DispatchFinished | DispatchUnfilled | DispatchFailed;

export interface DispatchFailed {
  id: string;
  state: "failed";
}

export interface DispatchFigures {
  in_play: number;
  hourly: DispatchHour[];
  three: TableRecords;
  four: TableRecords;
}

export interface DispatchFinished {
  id: string;
  state: "finished";
  games: DispatchedGame[];
}

export interface DispatchHour {
  t: number;
  unfinished: number;
  hanchan: number;
  east: number;
}

export interface DispatchJoining {
  id: string;
  state: "joining";
}

export interface DispatchPlaying {
  id: string;
  state: "playing";
}

export interface DispatchRequest {
  players: 3 | 4;
  room: string;
  east: boolean;
  count: number;
  style: ReviewMode;
  speed: "fast" | "normal" | "slow";
}

export interface DispatchUnfilled {
  id: string;
  state: "unfilled";
}

export interface DispatchWaiting {
  id: string;
  state: "waiting";
  leaves_at: number;
}

export interface DispatchedGame {
  log_id: string;
  seat: number | null;
}

export interface EditCheck {
  seat: number;
  east: boolean;
  events: Record<string, unknown>[];
}

export interface EditConflict {
  at: number;
  reason: string;
}

export interface EditFigures {
  last_24h: ByWhom;
  last_30d: ByWhom;
  hourly: WhomHour[];
}

export interface EditRequest {
  names: string[];
  seat: number;
  east: boolean;
  mode: ReviewMode;
  events: Record<string, unknown>[];
  source?: string | null;
  results?: unknown[];
  focus: number;
}

export interface EditedFrom {
  review: string | null;
  focus: number;
  edited: number[];
  completion: Completion;
  belief: string | null;
}

export interface ErrorDetail {
  code: "room_not_found" | "invalid_token" | "invalid_request" | "service_unavailable" | "internal_error" | "not_authorized" | "room_not_invitable" | "seat_taken" | "round_not_finished" | "hand_not_found" | "link_unrecognized" | "log_not_found" | "log_fetch_failed" | "log_fetch_busy" | "log_fetch_quota" | "link_limit" | "log_unreadable" | "log_too_long" | "log_unsupported" | "review_mode_mismatch" | "log_no_red_fives" | "log_negative_scores" | "log_kuikae" | "log_outside_our_rules" | "log_missing_information" | "log_hand_not_rebuilt" | "log_ambiguous_record" | "review_not_found" | "review_queue_full" | "review_limit" | "review_failed" | "human_check_failed" | "tables_full" | "seat_limit" | "branch_unavailable" | "game_not_finished" | "report_limit" | "dispatch_not_found" | "evaluation_not_found" | "move_stale" | "not_your_turn" | "move_illegal" | "hand_over" | "table_waiting" | "game_not_started" | "move_failed" | "page_outdated";
  message: string;
  params: Record<string, string | number>;
}

export interface ErrorEnvelope {
  detail: ErrorDetail;
}

export interface Evaluation {
  key: string;
  title: string;
  status: string;
  started: string;
  sides: EvaluationSide[];
  points: number[];
  length: string;
  referee: string;
  generated_at: string;
  faults: EvaluationFaults;
  sample: EvaluationSample;
  edge: MeanCi;
  lone: MeanCi[];
  mean_place: EvaluationRow;
  scorings: EvaluationScoring[];
  sections: EvaluationSection[];
  yaku: EvaluationRow[];
  spread: EvaluationSpread | null;
  samples: EvaluationSampleGame[];
}

export interface EvaluationFaults {
  illegal_replies: number;
  rejected_events: number;
  rule_divergences: number;
  unscored_wins: number;
}

export interface EvaluationRow {
  label: string;
  kind: "rate" | "points" | "number" | "place";
  left: number | null;
  right: number | null;
  left_error: number | null;
  right_error: number | null;
}

export interface EvaluationSample {
  groups: number;
  planned: number;
  hanchans: number;
  waiting: number;
  hands: number;
}

export interface EvaluationSampleGame {
  group: number;
  lone: string;
  seat: number;
  scores: number[];
  log_id: string;
  review_id: string | null;
}

export interface EvaluationScoring {
  key: string;
  points: number[];
  edge: MeanCi;
  lone: MeanCi[];
  spread: EvaluationSpread | null;
}

export interface EvaluationSection {
  title: string;
  rows: EvaluationRow[];
}

export interface EvaluationSide {
  key: string;
  name: string;
  style: string | null;
  version: string | null;
}

export interface EvaluationSpread {
  group_sd: number;
  independent_sd: number;
  variance_ratio: number;
}

export interface Failed {
  id: string;
  status: "failed";
  error: string;
  conflict?: EditConflict;
}

export interface Finished {
  id: string;
  status: "done";
}

export interface FinishedReview {
  id: string;
  reviewer: "miai" | "external";
  status: "done";
  review: Review;
}

export type FourPlayerMode = "first" | "balanced" | "avoid_fourth" | "human";

export interface FourPlayerModes {
  first: number;
  balanced: number;
  avoid_fourth: number;
  human: number;
}

export interface HeldTile {
  pai: string;
  seats: number[][];
}

export interface Hello {
  type: "hello";
  player_token: string;
  protocol: string;
}

export interface HumanCheck {
  site_key: string | null;
  proof_of_work: ProofOfWork | null;
  majsoul_links: boolean;
  tenhou_dispatch: boolean;
  health: boolean;
}

export interface KeptLog {
  id: string;
}

export interface LatencySnapshot {
  count: number;
  window: number;
  mean_ms: number | null;
  p50_ms: number | null;
  p90_ms: number | null;
  p99_ms: number | null;
  max_ms: number | null;
  per_minute_15m: number;
}

export interface LeftTable {
  state: "closed" | "over";
}

export interface LinkRequest {
  link: string;
}

export type LiveMove = Pick | Riichi | NextHand;

export interface LiveView {
  seat: number;
  names: string[];
  miai_seats: number[];
  east: boolean;
  single: boolean;
  events: MjaiEvent[];
  results: ResultEntry[];
  options: MjaiEvent[];
  riichi_discards: MjaiEvent[];
  turn: number;
  waiting: boolean;
  over: boolean;
  announcing: boolean;
  place_points: number[];
  points_per_pt: number | null;
}

export interface LocalPlayers {
  held: number;
  capacity: number;
}

export interface MajsoulAccount {
  resting_seconds: number;
  current: boolean;
  left: number;
  cap: number;
  calls: number;
}

export interface MajsoulPool {
  available: true;
  accounts: MajsoulAccount[];
  ready_at: number | null;
  fetched: number;
  refusals: number;
  fetched_24h: number;
  calls_per_day: number;
}

export interface MeanCi {
  mean: number | null;
  sem: number | null;
  ci95_low: number | null;
  ci95_high: number | null;
}

export interface MjaiEvent {
  type: string;
  id?: number;
  actor?: number;
  target?: number;
  pai?: string;
  tsumogiri?: boolean;
  consumed?: string[];
  names?: string[];
  num_players?: number;
  aka_flag?: boolean;
  rule?: Record<string, unknown>;
  bakaze?: string;
  kyoku?: number;
  honba?: number;
  kyotaku?: number;
  oya?: number;
  dora_marker?: string;
  scores?: number[];
  deltas?: number[];
  tehais?: (string[] | null)[];
  tehai?: string[];
  tehai_seat?: number;
  tehai_drawn?: string | null;
  completion?: Completion;
  ura_markers?: string[];
  reason?: string;
  yaku?: ([string, number | null])[];
  points?: string;
  pao?: number | null;
  fu?: number | null;
  han?: number | null;
}

export interface MoveRefusal {
  type: "error";
  code: "move_stale" | "not_your_turn" | "move_illegal" | "hand_over" | "table_waiting" | "game_not_started" | "move_failed";
  message: string;
  params: Record<string, string | number>;
  decision_key: string;
  submission: string;
}

export interface NextHand {
  next: true;
}

export interface NoMatch {
}

export interface OpenedTable {
  room_id: string;
  your_seat: number;
  your_token: string;
}

export interface OutdatedRefusal {
  type: "error";
  code: "page_outdated";
  message: string;
  params: Record<string, string | number>;
  protocol: string;
}

export interface PageProblem {
  kind: "render" | "error" | "rejection" | "unavailable";
  route: string;
  build: string;
  message: string;
  stack: string;
  component_stack: string;
}

export interface PageProblemAnswer {
  recorded: true;
}

export interface Pick {
  pick: number;
}

export interface Ping {
  type: "ping";
}

export interface Places {
  key: string;
  games: number;
  places: number[];
  place: MeanCi;
}

export interface PlayerRecord {
  games: number;
  since: number | null;
  hands: number;
  wins: number;
  deal_ins: number;
  riichi: number;
  places: Places[];
}

export interface PlayersUnknown {
  error: "unavailable" | "malformed";
}

export interface Pong {
  type: "pong";
}

export interface Problems {
  refused: RefusedLinks[];
  queue_full: number;
  human_check_failed: number;
  review_limit: number;
  review_refused: Record<string, number>;
  faults: Record<string, number>;
}

export interface ProofOfWork {
  modulus: string;
  steps: number;
  now: number;
}

export interface QueryDay {
  calls: number | null;
  addresses: number | null;
  answered: number | null;
  followed: number | null;
  departed: number | null;
}

export interface Queued {
  id: string;
  status: "queued";
  ahead: number;
  elapsed: number;
  estimate: number;
}

export interface ReadLink {
  log: TenhouLog;
  seat: number | null;
}

export interface Receipt {
  receipt: string;
}

export interface RecentReviews {
  count: number;
  mean_seconds: number | null;
}

export interface Refusal {
  type: "error";
  code: "room_not_found" | "invalid_token" | "invalid_request" | "service_unavailable" | "internal_error" | "not_authorized" | "room_not_invitable" | "seat_taken" | "round_not_finished" | "hand_not_found" | "link_unrecognized" | "log_not_found" | "log_fetch_failed" | "log_fetch_busy" | "log_fetch_quota" | "link_limit" | "log_unreadable" | "log_too_long" | "log_unsupported" | "review_mode_mismatch" | "log_no_red_fives" | "log_negative_scores" | "log_kuikae" | "log_outside_our_rules" | "log_missing_information" | "log_hand_not_rebuilt" | "log_ambiguous_record" | "review_not_found" | "review_queue_full" | "review_limit" | "review_failed" | "human_check_failed" | "tables_full" | "seat_limit" | "branch_unavailable" | "game_not_finished" | "report_limit" | "dispatch_not_found" | "evaluation_not_found";
  message: string;
  params: Record<string, string | number>;
}

export interface RefusedLinks {
  code: string;
  site: string;
  count: number;
}

export type ReportFunction = "analysis" | "majsoul" | "tenhou" | "tables" | "api" | "bots";

export interface ReportRequest {
  function: ReportFunction;
  page: string;
  code: "room_not_found" | "invalid_token" | "invalid_request" | "service_unavailable" | "internal_error" | "not_authorized" | "room_not_invitable" | "seat_taken" | "round_not_finished" | "hand_not_found" | "link_unrecognized" | "log_not_found" | "log_fetch_failed" | "log_fetch_busy" | "log_fetch_quota" | "link_limit" | "log_unreadable" | "log_too_long" | "log_unsupported" | "review_mode_mismatch" | "log_no_red_fives" | "log_negative_scores" | "log_kuikae" | "log_outside_our_rules" | "log_missing_information" | "log_hand_not_rebuilt" | "log_ambiguous_record" | "review_not_found" | "review_queue_full" | "review_limit" | "review_failed" | "human_check_failed" | "tables_full" | "seat_limit" | "branch_unavailable" | "game_not_finished" | "report_limit" | "dispatch_not_found" | "evaluation_not_found" | "move_stale" | "not_your_turn" | "move_illegal" | "hand_over" | "table_waiting" | "game_not_started" | "move_failed" | "page_outdated" | null;
}

export interface Reported {
  reported: true;
}

export type ResultEntry = unknown[];

export interface Review {
  format: 4;
  names: string[];
  miai_seats: number[];
  seat: number;
  mode: BotMode;
  bot_name: string;
  east: boolean;
  events: MjaiEvent[];
  results: ResultEntry[];
  decisions: ReviewDecision[];
  tiles: ReviewTiles[];
  summary: ReviewSummary;
  place_points: number[];
  points_per_pt: number | null;
  branch?: ReviewBranch;
  edited?: EditedFrom;
}

export interface ReviewBranch {
  review: string;
  at: number;
  belief: string;
  sources: ("recorded" | "sampled" | "borrowed")[];
}

export interface ReviewDecision {
  at: number;
  played: number | null;
  matched: boolean | null;
  bad: boolean | null;
  options: ReviewOption[];
  speculative_discards: ReviewOption[];
}

export interface ReviewFigures {
  last_10min: RecentReviews;
  last_24h: DayReviews;
  last_30d: Count;
  hourly: ReviewHour[];
  users: Users | null;
  edits: EditFigures;
}

export interface ReviewHour {
  t: number;
  people: number;
  scripts: number;
  tenhou: number;
  majsoul: number;
  table: number;
  pasted: number;
  simulation: number;
  three: ThreePlayerModes;
  four: FourPlayerModes;
}

export type ReviewMode = ThreePlayerMode | FourPlayerMode;

export interface ReviewOption {
  event: MjaiEvent;
  p: number;
  classes: number[];
  reward: number | null;
}

export type ReviewProgress = Queued | Running | Failed | Finished;

export interface ReviewQueue {
  limit: number;
  waiting: number;
  running: RunningReview | null;
}

export interface ReviewRequest {
  log: Record<string, unknown>;
  seat: number;
  mode: ReviewMode;
}

export interface ReviewSeconds {
  mean: number;
  p95: number;
  max: number;
  timed: number;
}

export type ReviewStatus = Queued | Running | Failed | FinishedReview;

export interface ReviewSummary {
  decisions: number;
  matched: number;
  bad: number;
  agreement: number;
}

export interface ReviewTiles {
  at: number;
  tiles: HeldTile[];
}

export interface Riichi {
  riichi: number;
  discard: number;
}

export interface RiichiActionTraffic {
  scope: "queries_since_process_start";
  uptime_seconds: number;
  pending: number;
  players: LocalPlayers | SeatPlayers | PlayersUnknown;
  completed: number;
  invalid_infosets: number;
  failed: number;
  queue_rejections: number;
  cancelled: number;
  mean_response_seconds: number | null;
  latency: LatencySnapshot;
  last_24h: QueryDay;
  hourly: CallsHour[];
}

export interface RiichiStats {
  generated_at: string;
  server: ServerSnapshot;
  queue: ReviewQueue;
  reviews: ReviewFigures;
  problems: Problems | null;
  links_read: Record<string, number> | null;
  majsoul: MajsoulPool | null;
  majsoul_status: "unavailable" | "disabled" | "available";
  tables: TableFigures | null;
  tenhou: DispatchFigures | null;
  action_api: RiichiActionTraffic;
}

export interface RoomAnswer_RoomMeta_ {
  ready: boolean;
  room: RoomMeta;
}

export interface RoomMessage_str_RoomMeta_ {
  type: "room";
  ready: false;
  your_seat: string;
  revision: number;
  submission: string;
  refusal: MoveRefusal | null;
  room: RoomMeta;
}

export interface RoomMeta {
  code: string;
  mode: RoomMode;
  east: boolean;
  single: boolean;
  seats: Record<string, SeatMeta>;
}

export type RoomMode = "1h-2b" | "1h-3b";

export interface Running {
  id: string;
  status: "running";
  ahead: number;
  elapsed: number;
  estimate: number;
}

export interface RunningReview {
  elapsed: number;
  estimate: number;
  mode: BotMode;
  source: string;
}

export interface SeatMeta {
  kind: "human" | "bot";
  display_name: string;
}

export interface SeatPlayers {
  capacity: number;
  held: number;
  held_by_origin: SeatsByOrigin;
  external_capacity: number;
  caches: number;
  cached_by_origin: SeatsByOrigin;
}

export interface SeatRequest {
  player_token: string;
}

export interface SeatsByOrigin {
  external: number;
  internal: number;
}

export interface ServerSnapshot {
  started_at: string;
  uptime_seconds: number;
  memory_rss_mb: number | null;
  memory_peak_mb: number;
}

export interface Spread {
  median: number;
  q1: number;
  q3: number;
}

export interface StateMessage_str_RoomMeta_LiveView_NoMatch_ {
  type: "state";
  ready: true;
  your_seat: string;
  revision: number;
  submission: string;
  refusal: MoveRefusal | null;
  room: RoomMeta;
  view: LiveView;
  match: NoMatch;
}

export interface TableFigures {
  three: TableRecords;
  four: TableRecords;
  playing: number;
  since: number | null;
  opened: number;
  finished: number;
  last_24h: TablesDay;
  hands: number;
  wins: number;
  deal_ins: number;
  riichi: number;
  hourly: TablesHour[];
}

export interface TableRecords {
  current: PlayerRecord;
  every: PlayerRecord;
}

export interface TableRequest {
  mode: RoomMode;
  east: boolean;
  single?: boolean;
  style: ReviewMode;
  display_name: string;
}

export interface TablesDay {
  opened: number;
  finished: number;
  scripts: number;
}

export interface TablesHour {
  t: number;
  finished: number;
  unfinished: number;
  scripts: number;
  hanchan: number;
  east: number;
  single: number;
  take_over: number;
}

export type TenhouLog = Record<string, unknown>;

export type ThreePlayerMode = "first" | "balanced" | "avoid_third";

export interface ThreePlayerModes {
  first: number;
  balanced: number;
  avoid_third: number;
}

export interface Users {
  last_24h: number;
  last_7d: number;
  reviews: number;
  tables: number;
  tenhou: number;
  last_30d: UsersByService;
}

export interface UsersByService {
  reviews: number;
  tables: number;
  tenhou: number;
}

export interface WhomHour {
  t: number;
  people: number;
  scripts: number;
}

export type PageMessage = Hello | Ping | Action_LiveMove_;

export type ServerMessage = Pong | Refusal | MoveRefusal | OutdatedRefusal | RoomMessage_str_RoomMeta_ | StateMessage_str_RoomMeta_LiveView_NoMatch_;

export interface Paths {
  "GET /api/commands": {
    params: never;
    query: never;
    body: never;
    response: Record<string, unknown>;
    headers: { "x-miai-receipt": string };
    accepted: Receipt;
  };
  "POST /api/edits/check": {
    params: never;
    query: never;
    body: EditCheck;
    response: CheckedEdit;
    accepted: Receipt;
  };
  "POST /api/edits/review": {
    params: never;
    query: never;
    body: EditRequest;
    response: ReviewProgress;
    headers: { "X-Human-Check"?: string; "X-Proof-Of-Work"?: string };
  };
  "GET /api/evaluations/{name}": {
    params: { name: string };
    query: never;
    body: never;
    response: Evaluation;
  };
  "POST /api/health/report": {
    params: never;
    query: never;
    body: ReportRequest;
    response: Reported;
    headers: { "X-Human-Check"?: string; "X-Proof-Of-Work"?: string };
  };
  "GET /api/human-check": {
    params: never;
    query: never;
    body: never;
    response: HumanCheck;
  };
  "POST /api/logs": {
    params: never;
    query: never;
    body: LinkRequest;
    response: ReadLink;
    headers: { "X-Human-Check"?: string; "X-Proof-Of-Work"?: string };
    accepted: Receipt;
  };
  "POST /api/page-problems": {
    params: never;
    query: never;
    body: PageProblem;
    response: PageProblemAnswer;
  };
  "POST /api/reviews": {
    params: never;
    query: never;
    body: ReviewRequest;
    response: ReviewProgress;
    headers: { "X-Human-Check"?: string; "X-Proof-Of-Work"?: string };
  };
  "GET /api/reviews/{id}": {
    params: { id: string };
    query: never;
    body: never;
    response: ReviewStatus;
  };
  "POST /api/reviews/{id}/simulate": {
    params: { id: string };
    query: never;
    body: BranchRequest;
    response: ReviewProgress;
    headers: { "X-Human-Check"?: string; "X-Proof-Of-Work"?: string };
  };
  "POST /api/reviews/{id}/take-over": {
    params: { id: string };
    query: never;
    body: BranchRequest;
    response: OpenedTable;
    headers: { "X-Human-Check"?: string; "X-Proof-Of-Work"?: string };
    accepted: Receipt;
  };
  "POST /api/rooms": {
    params: never;
    query: never;
    body: TableRequest;
    response: OpenedTable;
    headers: { "X-Human-Check"?: string; "X-Proof-Of-Work"?: string };
    accepted: Receipt;
  };
  "GET /api/rooms/{code}": {
    params: { code: string };
    query: never;
    body: never;
    response: RoomAnswer_RoomMeta_;
  };
  "POST /api/rooms/{code}/leave": {
    params: { code: string };
    query: never;
    body: SeatRequest;
    response: LeftTable;
    accepted: Receipt;
  };
  "POST /api/rooms/{code}/log": {
    params: { code: string };
    query: never;
    body: SeatRequest;
    response: KeptLog;
  };
  "POST /api/rooms/{code}/review": {
    params: { code: string };
    query: never;
    body: SeatRequest;
    response: ReviewProgress;
  };
  "GET /api/stats": {
    params: never;
    query: never;
    body: never;
    response: RiichiStats;
  };
  "POST /api/tenhou/dispatches": {
    params: never;
    query: never;
    body: DispatchRequest;
    response: Dispatch;
    headers: { "X-Human-Check"?: string; "X-Proof-Of-Work"?: string };
  };
  "GET /api/tenhou/dispatches/{id}": {
    params: { id: string };
    query: never;
    body: never;
    response: Dispatch;
  };
}
