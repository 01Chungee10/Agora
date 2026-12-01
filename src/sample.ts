import type { Deck } from './types';
export function sampleDeck():Deck{return {id:crypto.randomUUID(),title:'AI와 함께 일하는 우리',description:'인사·교육 담당자를 위한 참여형 워크숍. 경험을 나누고, 함께 배우는 다섯 가지 질문.',mode:'kahoot',questions:[
{id:crypto.randomUUID(),type:'poll',title:'지금, AI를 가장 많이 활용하는 업무는 무엇인가요?',options:['자료 조사와 요약','교육 콘텐츠 제작','데이터 분석','아직 탐색 중이에요'],correct:[],seconds:0,points:0,multiple:false,explanation:''},
{id:crypto.randomUUID(),type:'wordcloud',title:'AI와 함께 일한다면, 어떤 변화가 가장 기대되나요?',options:[],correct:[],seconds:0,points:0,multiple:false,explanation:''},
{id:crypto.randomUUID(),type:'quiz',title:'ADDIE에서 교육의 필요와 학습자를 먼저 파악하는 단계는?',options:['분석 · Analysis','설계 · Design','개발 · Development','평가 · Evaluation'],correct:[0],seconds:30,points:1000,multiple:false,explanation:'분석 단계에서는 수행 문제, 학습자의 특성과 요구, 교육 환경을 살펴봅니다.'},
{id:crypto.randomUUID(),type:'rating',title:'이번 워크숍에서 배운 내용을 현업에 적용할 자신이 있나요?',options:[],correct:[],seconds:0,points:0,multiple:false,explanation:''},
{id:crypto.randomUUID(),type:'open',title:'돌아가서 가장 먼저 시도해 볼 일을 하나 적어주세요.',options:[],correct:[],seconds:0,points:0,multiple:false,explanation:''}
]};}
