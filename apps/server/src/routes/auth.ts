import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  DEFAULT_PRIVACY_SETTINGS,
  type ActivityRecap,
  type PrivacySettings,
  type UserPreferenceTag,
} from '@agree-then-go/domain';
import type { ServerContext } from '../context';
import { requireAuth } from '../auth/guards';
import { signJwt } from '../auth/jwt';
import { hashPassword, verifyPassword } from '../auth/password';
import { queryOne, runInTransaction } from '../db/database';
import {
  generateId,
  mapRowToUserProfile,
  pickAvatarColor,
  type UserRow,
} from '../db/helpers';
import {
  privacySettingsSchema,
  scheduleBusySlotSchema,
  userPreferenceTagSchema,
} from '../db/schemas';
import { AppError, sendOk } from '../errors';

const PHONE_REGEX = /^\+?\d{7,15}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const registerBodySchema = z.object({
  account: z.string().trim().min(1, '请输入手机号或邮箱'),
  password: z.string().min(6, '密码长度至少为 6 位'),
  nickname: z.string().trim().min(1, '请输入昵称').max(24, '昵称长度不能超过 24 个字符'),
});

const loginBodySchema = z.object({
  account: z.string().trim().min(1, '请输入手机号或邮箱'),
  password: z.string().min(1, '请输入密码'),
});

const patchMeBodySchema = z.object({
  nickname: z.string().trim().min(1, '昵称不能为空').max(24).optional(),
  bio: z.string().trim().max(160).optional(),
  schedule: z.array(scheduleBusySlotSchema).optional(),
  preferences: z.array(userPreferenceTagSchema).optional(),
  privacySettings: privacySettingsSchema.partial().strict().refine(
    (settings) => Object.keys(settings).length > 0, '请指定要修改的隐私开关',
  ).optional(),
  privacyRevision: z.number().int().nonnegative().safe().optional(),
});

const createRecapBodySchema = z.object({
  activityTitle: z.string().trim().min(1, '请输入活动名称').max(80),
  dateLabel: z.string().trim().min(1, '请输入活动日期').max(40),
  rating: z.number().min(1).max(5),
  budgetPerPerson: z.number().min(0),
  takeaway: z.string().trim().min(1, '请填写本次活动复盘心得').max(300),
  extractPreference: z.boolean().optional(),
});

function parseAccountIdentifier(raw: string): { phone: string | null; email: string | null } {
  const trimmed = raw.trim();
  if (EMAIL_REGEX.test(trimmed)) {
    return { phone: null, email: trimmed.toLowerCase() };
  }
  const compactPhone = trimmed.replace(/[\s-]/g, '');
  if (PHONE_REGEX.test(compactPhone)) {
    return { phone: compactPhone, email: null };
  }
  throw new AppError(400, 'VALIDATION_ERROR', '请输入有效的手机号或邮箱地址', {
    field: 'account',
  });
}

function classifyPreferenceCategory(takeaway: string): UserPreferenceTag['category'] {
  if (/辣|吃|菜|甜品|咖啡|餐|忌口|素/.test(takeaway)) {
    return 'food';
  }
  if (/预算|贵|划算|省钱|性价比|人均/.test(takeaway)) {
    return 'budget';
  }
  if (/赶|累|慢|轻松|早起|节奏|午后/.test(takeaway)) {
    return 'pace';
  }
  if (/徒步|室内|展|拍照|桌游|户外|爬山/.test(takeaway)) {
    return 'activity';
  }
  return 'general';
}

function deriveExtractedPreferenceLabel(takeaway: string): string {
  const cleaned = takeaway.replace(/[。！!？?]+$/, '').trim();
  return cleaned.length > 28 ? `${cleaned.slice(0, 28)}…` : cleaned;
}

export function registerAuthRoutes(app: FastifyInstance, ctx: ServerContext): void {
  app.post('/api/v1/auth/register', async (request, reply) => {
    const body = registerBodySchema.parse(request.body);
    const { phone, email } = parseAccountIdentifier(body.account);

    const existing = phone
      ? (ctx.db.prepare('SELECT id FROM users WHERE phone = ?').get(phone) as { id: string } | undefined)
      : (ctx.db.prepare('SELECT id FROM users WHERE email = ?').get(email) as { id: string } | undefined);

    if (existing) {
      throw new AppError(409, 'AUTH_ACCOUNT_CONFLICT', '该手机号或邮箱已注册，请直接登录', {
        field: 'account',
      });
    }

    const userId = generateId('usr');
    const nowIso = new Date().toISOString();
    const passwordHash = hashPassword(body.password);
    const avatarColor = pickAvatarColor(userId + body.nickname);

    ctx.db
      .prepare(
        `INSERT INTO users (
          id, phone, email, password_hash, nickname, avatar_color, bio,
          privacy_settings_json, schedule_json, preferences_json, recaps_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, '', ?, '[]', '[]', '[]', ?)`,
      )
      .run(
        userId,
        phone,
        email,
        passwordHash,
        body.nickname,
        avatarColor,
        JSON.stringify(DEFAULT_PRIVACY_SETTINGS),
        nowIso,
      );

    const row = queryOne<UserRow>(ctx.db, 'SELECT * FROM users WHERE id = ?', userId)!;
    const token = signJwt(userId, ctx.config.jwtSecret);
    return sendOk(reply, { token, user: mapRowToUserProfile(row) }, undefined, 201);
  });

  app.post('/api/v1/auth/login', async (request, reply) => {
    const body = loginBodySchema.parse(request.body);
    const trimmed = body.account.trim();
    const isEmail = EMAIL_REGEX.test(trimmed);
    const lookupKey = isEmail ? trimmed.toLowerCase() : trimmed.replace(/[\s-]/g, '');

    const row = isEmail
      ? queryOne<UserRow>(ctx.db, 'SELECT * FROM users WHERE email = ?', lookupKey)
      : queryOne<UserRow>(ctx.db, 'SELECT * FROM users WHERE phone = ?', lookupKey);

    if (!row || !verifyPassword(body.password, row.password_hash)) {
      throw new AppError(401, 'AUTH_INVALID_CREDENTIALS', '账号不存在或密码错误');
    }

    const token = signJwt(row.id, ctx.config.jwtSecret);
    return sendOk(reply, { token, user: mapRowToUserProfile(row) });
  });

  app.get('/api/v1/auth/me', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const row = queryOne<UserRow>(ctx.db, 'SELECT * FROM users WHERE id = ?', authUser.id)!;
    return sendOk(reply, { user: mapRowToUserProfile(row) });
  });

  app.patch('/api/v1/auth/me', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const body = patchMeBodySchema.parse(request.body);
    if (body.privacySettings && body.privacyRevision === undefined) {
      throw new AppError(400, 'VALIDATION_ERROR', '缺少隐私设置版本，请更新客户端后重试', {
        field: 'privacyRevision',
      });
    }
    const user = runInTransaction(ctx.db, () => {
      const read = () => mapRowToUserProfile(
        queryOne<UserRow>(ctx.db, 'SELECT * FROM users WHERE id = ?', authUser.id)!,
      );
      const current = read();
      const revisions = { ...current.privacyRevisions };
      const next = current.privacyRevision + (body.privacySettings ? 1 : 0);
      if (body.privacySettings && body.privacyRevision !== undefined) {
        for (const key of Object.keys(body.privacySettings) as (keyof PrivacySettings)[]) {
          // A write to another key cannot invalidate this choice. Repeated opt-outs still advance it.
          if (body.privacyRevision < revisions[key] || body.privacyRevision > current.privacyRevision) {
            throw new AppError(409, 'VALIDATION_ERROR', '该隐私开关已更新，请查看最新设置后重新选择', {
              field: 'privacySettings.' + key,
            });
          }
          revisions[key] = next;
        }
      }
      ctx.db.prepare(
        `UPDATE users SET nickname = ?, bio = ?, schedule_json = ?, preferences_json = ?,
           privacy_settings_json = COALESCE(?, privacy_settings_json),
           privacy_revisions_json = COALESCE(?, privacy_revisions_json), privacy_revision = ?
         WHERE id = ?`,
      ).run(
        body.nickname ?? current.nickname,
        body.bio ?? current.bio,
        JSON.stringify(body.schedule ?? current.schedule),
        JSON.stringify(body.preferences ?? current.preferences),
        body.privacySettings ? JSON.stringify({ ...current.privacySettings, ...body.privacySettings }) : null,
        body.privacySettings ? JSON.stringify(revisions) : null,
        next, authUser.id,
      );
      return read();
    });
    if (body.privacySettings?.enableLocalNotifications === false) {
      ctx.hub.notifyRemindersDisabled(user.id, user.privacyRevisions.enableLocalNotifications);
    }
    return sendOk(reply, { user });
  });

  app.post('/api/v1/auth/me/recaps', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const body = createRecapBodySchema.parse(request.body);
    const currentRow = queryOne<UserRow>(ctx.db, 'SELECT * FROM users WHERE id = ?', authUser.id)!;
    const current = mapRowToUserProfile(currentRow);

    const nowIso = new Date().toISOString();
    const shouldExtract =
      body.extractPreference === true && current.privacySettings.enableAiPreferenceLearning;
    const extractedLabel = shouldExtract
      ? deriveExtractedPreferenceLabel(body.takeaway)
      : undefined;

    const newRecap: ActivityRecap = {
      id: generateId('rcp'),
      activityTitle: body.activityTitle,
      dateLabel: body.dateLabel,
      rating: body.rating,
      budgetPerPerson: body.budgetPerPerson,
      takeaway: body.takeaway,
      ...(extractedLabel ? { extractedPreference: extractedLabel } : {}),
      createdAt: nowIso,
    };

    const nextRecaps = [newRecap, ...current.recaps];
    const nextPreferences = [...current.preferences];

    if (extractedLabel && !nextPreferences.some((p) => p.label === extractedLabel)) {
      nextPreferences.unshift({
        id: generateId('pref'),
        label: extractedLabel,
        category: classifyPreferenceCategory(body.takeaway),
        source: 'recap_extracted',
        createdAt: nowIso,
      });
    }

    ctx.db
      .prepare('UPDATE users SET recaps_json = ?, preferences_json = ? WHERE id = ?')
      .run(JSON.stringify(nextRecaps), JSON.stringify(nextPreferences), authUser.id);

    const updatedRow = queryOne<UserRow>(ctx.db, 'SELECT * FROM users WHERE id = ?', authUser.id)!;
    return sendOk(reply, { user: mapRowToUserProfile(updatedRow) }, undefined, 201);
  });
}
