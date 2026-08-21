/**
 * Editable text for the Survey screen's fixed questions. Question *types*
 * (star ratings, payment chips, reliability chips, yes/no) are not
 * configurable — only the wording shown to the customer, stored as plain
 * settings rows via the existing generic getSetting/setSetting.
 */
export const SURVEY_QUESTION_DEFAULTS = {
  survey_title:               'How was your experience?',
  survey_q_speed:             'Speed',
  survey_q_quality:           'Print Quality',
  survey_q_ease:              'Ease of Use',
  survey_q_payment:           'Payment Method',
  survey_q_reliability:       'Machine Reliability',
  survey_q_recommend:         'Would you use this kiosk again?',
} as const;

export type SurveyQuestionKey = keyof typeof SURVEY_QUESTION_DEFAULTS;

export const SURVEY_QUESTION_FIELDS: { key: SurveyQuestionKey; label: string }[] = [
  { key: 'survey_title',         label: 'Screen Title' },
  { key: 'survey_q_speed',       label: 'Speed Question' },
  { key: 'survey_q_quality',     label: 'Print Quality Question' },
  { key: 'survey_q_ease',        label: 'Ease of Use Question' },
  { key: 'survey_q_payment',     label: 'Payment Method Question' },
  { key: 'survey_q_reliability', label: 'Machine Reliability Question' },
  { key: 'survey_q_recommend',   label: 'Would-You-Return Question' },
];
