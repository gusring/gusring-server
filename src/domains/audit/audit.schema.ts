import { z } from '../../config/zod.js';
import { pageQuery } from '../../utils/common-schema.js';

export const AUDIT_ACTIONS = ['login', 'login_failed', 'logout', 'password_failed', 'feedback.status', 'feedback.delete', 'user.create', 'user.password', 'user.disable', 'user.enable', 'user.unlock', 'user.role', 'form.create', 'form.update', 'form.publish', 'form.delete'] as const;

/** 관리 기록 화면의 종류 거르기. login은 로그인·로그아웃·비밀번호 확인 실패, 나머지는 action 앞부분(feedback.·user.·form.) */
export const AUDIT_GROUPS = ['login', 'feedback', 'user', 'form'] as const;
export const LOGIN_ACTIONS = ['login', 'login_failed', 'logout', 'password_failed'];

export const listAuditQuery = pageQuery.extend({
  actor: z.string().max(64).optional().openapi({ description: '관리자 아이디 (토큰은 token, 서버 명령은 cli)' }),
  action: z.enum(AUDIT_ACTIONS).optional(),
  group: z.enum(AUDIT_GROUPS).optional().openapi({ description: '종류로 거르기 (action이 있으면 action이 먼저)' }),
});
export type ListAuditQuery = z.infer<typeof listAuditQuery>;

export const auditItem = z
  .object({
    id: z.string(),
    actor: z.string().openapi({ example: 'eunhyeon' }),
    action: z.string().openapi({ example: 'feedback.status' }),
    target: z.string().nullable().openapi({ description: '대상 id (피드백 id, 계정 아이디)' }),
    detail: z.unknown().nullable().openapi({ example: { status: 'resolved' } }),
    createdAt: z.string().openapi({ format: 'date-time' }),
  })
  .openapi('AuditLog');
