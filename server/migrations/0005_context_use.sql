-- What the model's session held when the reply ended: { tokens, limitTokens, compactsAtTokens, parts }.
alter table messages
  add column context_use jsonb;
