import type { InterfaceLocale } from '@/features/interface-language/locale';

type Copy = readonly [pt: string, en: string];
const stages: Readonly<Record<string, Copy>> = {
  cycle: ['Ciclo do worker', 'Worker cycle'],
  'review.load_revision': ['Carregar revisão', 'Load revision'],
  'review.prior_claims': ['Consultar verificações anteriores', 'Look up earlier fact checks'],
  'review.persist': ['Salvar revisão', 'Save review'],
  'review.reserve_budget': ['Reservar orçamento de IA', 'Reserve AI budget'],
  'review.settle_budget': ['Registrar consumo de IA', 'Record AI usage'],
  'review.gemini': ['Consultar Gemini', 'Call Gemini'],
  'review.tavily': ['Buscar fontes', 'Search for sources'],
  'review.validate': ['Validar revisão', 'Validate review'],
  'publication.validate': ['Validar publicação', 'Validate publication'],
  'publication.release': ['Publicar no blog', 'Publish to the blog'],
  'publication.enqueue': ['Enfileirar distribuição', 'Queue distribution'],
  'distribution.preview': ['Gerar prévia', 'Generate preview'],
  'distribution.health': ['Verificar conexão com Buffer', 'Check Buffer connection'],
  'distribution.pre_arm': ['Validar envio ao Buffer', 'Check whether sending to Buffer is allowed'],
  'distribution.buffer': ['Enviar ao Buffer', 'Send to Buffer'],
  'distribution.reconcile': ['Verificar status no Buffer', 'Check status in Buffer'],
};

const reasons: Readonly<Record<string, Copy>> = {
  OK: ['Etapa concluída', 'Step completed'],
  WORKER_PROCESSED: ['Ciclo concluído', 'Cycle processed'],
  STALE_INTENT: ['A publicação ou o destino mudou', 'The publication or destination changed'],
  CHANNEL_INVALID: ['Canal indisponível ou incompatível', 'Channel unavailable or incompatible'],
  LEASE_LOST: ['A reserva do worker expirou ou mudou', 'The worker lease expired or changed'],
  PREVIEW_CHANGED: ['A prévia mudou antes do envio', 'The preview changed before sending'],
  APPROVAL_REQUIRED: ['A prévia ainda precisa da sua aprovação', 'The preview still needs your approval'],
  HEALTH_STALE: ['A verificação do canal precisa ser atualizada', 'The channel health check needs refreshing'],
  PROVIDER_BLOCKED: ['Verifique a conexão e o canal nas configurações', 'Check the connection and channel in settings'],
  ATTEMPTS_EXHAUSTED: ['Limite de tentativas atingido', 'Attempt limit reached'],
  REVISION_READ_FAILED: ['Não foi possível carregar a revisão', 'Could not load the revision'],
  CONTINUITY_READ_FAILED: ['Não foi possível consultar verificações anteriores', 'Could not look up earlier fact checks'],
  STALE_REVISION: ['A revisão mudou enquanto era analisada', 'The revision changed during review'],
  STALE_LEASE: ['A reserva do worker expirou ou mudou', 'The worker lease expired or changed'],
  BUDGET_EXCEEDED: ['O limite de IA impediu a solicitação', 'The AI budget blocked the request'],
  BUDGET_RESERVE_FAILED: ['Não foi possível reservar orçamento de IA', 'Could not reserve AI budget'],
  BUDGET_SETTLE_FAILED: ['Não foi possível registrar o consumo de IA', 'Could not record AI usage'],
  AI_DISABLED: ['IA indisponível. Confira as configurações', 'AI is unavailable. Check your settings'],
  AI_UNAVAILABLE: ['IA indisponível. Confira as configurações', 'AI is unavailable. Check your settings'],
  INVALID_REVIEW_OPTIONS: ['Configuração de revisão inválida', 'Invalid review options'],
  REVIEW_SEARCH_DISABLED: ['A busca de fontes está desativada', 'Source search is disabled'],
  INPUT_TOO_LARGE: ['A solicitação excedeu o tamanho permitido', 'The request exceeded the size limit'],
  INVALID_REVIEW_CHECKPOINT: ['A etapa anterior precisa ser refeita', 'The previous step needs to be rerun'],
  AI_REVIEW_OUTPUT_INVALID: ['A resposta da IA não passou na validação', 'The AI response failed validation'],
  PROVIDER_RATE_LIMITED: ['O provedor limitou as solicitações', 'The provider rate-limited requests'],
  PROVIDER_TIMEOUT: ['O provedor não respondeu a tempo', 'The provider did not respond in time'],
  PROVIDER_UNAVAILABLE: ['O provedor está indisponível', 'The provider is unavailable'],
  PROVIDER_REJECTED: ['O provedor recusou a solicitação', 'The provider rejected the request'],
  SEARCH_FAILED: ['Não foi possível buscar fontes', 'Could not search for sources'],
  PREVIEW_FAILED: ['Não foi possível gerar a prévia', 'Could not generate the preview'],
  INVALID_PREVIEW: ['A prévia não passou na validação', 'The preview failed validation'],
  PREVIEW_READY: ['Prévia pronta', 'Preview ready'],
  BUFFER_REJECTED: ['O Buffer recusou o envio', 'Buffer rejected the request'],
  PROVIDER_POST_ERROR: ['O Buffer informou falha na publicação', 'Buffer reported a publishing error'],
  BUFFER_POLL_RETRY: ['O post já existe no Buffer. O Readline vai consultar o status novamente.', 'The post already exists in Buffer. Readline will check its status again.'],
  BUFFER_UNKNOWN_EFFECT: ['Resultado incerto. Confira no Buffer antes de tentar novamente', 'Result uncertain. Check in Buffer before trying again'],
  BUFFER_DRAFT_ACCEPTED: ['Rascunho aceito pelo Buffer, ainda não publicado', 'Draft accepted by Buffer, not published'],
  BUFFER_PUBLISHED: ['Publicação confirmada no canal', 'Publication confirmed on the channel'],
  BUFFER_SCHEDULED: ['Envio agendado no Buffer', 'Scheduled in Buffer'],
  BUFFER_ACCEPTED: ['Solicitação aceita pelo Buffer, sem confirmação de publicação', 'Request accepted by Buffer, no publication confirmation'],
  BUFFER_WORKER_FAILED: ['Falha no processamento da distribuição', 'Distribution processing failed'],
  PUBLICATION_FAILED: ['Não foi possível publicar no blog', 'Could not publish to the blog'],
  REVIEW_STALE: ['A revisão precisa ser atualizada antes de publicar', 'Update the review before publishing'],
  PUBLICATION_STALE: ['A publicação mudou durante a operação', 'The publication changed during the operation'],
  STALE: ['A versão mudou durante a operação', 'The version changed during the operation'],
  FINDINGS_UNACKNOWLEDGED: ['Confirme as ressalvas da revisão factual', 'Acknowledge the remaining fact-check findings'],
  REVIEW_ACTIVE: ['A revisão ainda está em andamento', 'The review is still in progress'],
  ORIGINAL_ONLY: ['Publique a edição original', 'Publish the original edition'],
  PUBLICATION_SOURCE_CONFLICT: ['A publicação conflita com a edição original', 'The publication conflicts with the original edition'],
  INVALID_LOCALE: ['Idioma inválido', 'Invalid language'],
  TELEMETRY_WRITE_FAILED: ['Não foi possível gravar o diagnóstico', 'Could not store the diagnostic'],
  WORKER_STEP_FAILED: ['A etapa não pôde ser concluída', 'The step could not be completed'],
  REVIEW_QUEUE_FAILED: ['Falha na fila de revisão', 'Review queue failed'],
  OUTBOX_QUEUE_FAILED: ['Falha na fila de distribuição', 'Distribution queue failed'],
  WORKER_QUEUES_FAILED: ['Falha nas filas do worker', 'Worker queues failed'],
  NOT_FOUND: ['O registro não está disponível', 'The record is unavailable'],
  UNAUTHORIZED: ['A solicitação não foi autorizada', 'The request was not authorized'],
};

function localized(entries: Readonly<Record<string, Copy>>, key: string, locale: InterfaceLocale) {
  const text = Object.hasOwn(entries, key) ? entries[key] : ['Outro evento operacional', 'Other operational event'];
  return text[locale === 'en' ? 1 : 0];
}

export const diagnosticStageLabel = (key: string, locale: InterfaceLocale) => localized(stages, key, locale);
export const diagnosticCodeLabel = (key: string, locale: InterfaceLocale) => localized(reasons, key, locale);

export const isKnownDiagnosticCode = (key: string) => Object.hasOwn(reasons, key);
