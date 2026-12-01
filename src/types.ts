export type Mode = 'kahoot' | 'slido' | 'accuracy';
export type QuestionType = 'poll' | 'quiz' | 'wordcloud' | 'open' | 'rating' | 'ranking';
export interface Question { id:string; type:QuestionType; title:string; options:string[]; correct:number[]; seconds:number; points:number; multiple:boolean; explanation:string; }
export interface Deck {id:string;title:string;description:string;mode:Mode;questions:Question[];created_at?:string;updated_at?:string;}
export interface Participant {id:string;nickname:string;}
export interface LeaderboardRow extends Participant {score:number;correct_count:number;elapsed_ms:number;rank?:number;}
export interface QnaItem {id:string;body:string;nickname:string;status:'pending'|'published'|'answered'|'hidden';highlighted:boolean;upvotes:number;mine:boolean;voted:boolean;created_at:string;}
export interface SessionSnapshot {id:string;code:string;title:string;mode:Mode;status:'lobby'|'question'|'results'|'leaderboard'|'ended';current_index:number;questions:Question[];question_started_at:string|null;deadline:string|null;answers_open:boolean;results_visible:boolean;correct_visible:boolean;locked:boolean;moderation:boolean;revision:number;is_host:boolean;participants:Participant[];participant:(Participant&{submitted:boolean;answer:unknown;correct?:boolean;score?:number})|null;answer_count:number;results:{counts:number[];words:{text:string;count:number}[];texts:string[];average?:number;ranking?:number[]};leaderboard:LeaderboardRow[];qna:QnaItem[];server_now:string;created_at?:string;}
