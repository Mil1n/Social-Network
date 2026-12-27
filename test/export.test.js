import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationText } from '../public/export.js';
test('exports visible text without internal IDs, deleted messages or file bytes',()=> {
  const text=conversationText('Fixture', [{authorId:'secret-id',createdAt:'2026-01-01T10:00:00Z',text:'Hi',file:{name:'example.txt',data:'secret-bytes'},attachmentUrl:'https://example.com'},{authorId:'x',deletedAt:1,text:'deleted private'},{authorId:'x',text:'Still here',attachmentUrl:'javascript:bad'}],()=> 'Test');
  assert.match(text,/Hi/);assert.match(text,/example.txt/);assert.match(text,/Still here/);
  assert.doesNotMatch(text,/secret-id|secret-bytes|deleted private|javascript:/);
});
