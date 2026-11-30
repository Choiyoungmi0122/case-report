/**
 * 회원가입 → 이메일 인증 → 관리자 승인 → 로그인, 사례 주인 구분, 실험 경로는 관리자만(2026-11-30).
 *
 * 실제 MongoDB 를 쓴다(연구 DB 가 아니라 이름 뒤에 _auth_integration_test 를 붙인 DB). 끝나면 그 DB 를 지운다.
 * 메일은 보내지 않고 가로챈다. LLM 은 부르지 않는다.
 */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import dotenv from 'dotenv';
import express from 'express';

dotenv.config();

function buildTestMongoUri() {
  const configured = process.env.MONGODB_TEST_URI || process.env.MONGODB_URI;
  if (!configured) return 'mongodb://127.0.0.1:27017/care_auth_integration_test';
  const parsed = new URL(configured);
  const sourceDbName = parsed.pathname.replace(/^\//, '') || 'care';
  parsed.pathname = `/${sourceDbName}_auth_integration_test`;
  return parsed.toString();
}

async function run() {
  process.env.MONGODB_URI = buildTestMongoUri();
  process.env.LLM_USAGE_LOG_DISABLED = '1';

  const [
    { CaseModel, WriteActivityModel, ManuscriptReviewModel, ManuscriptReviewLogModel, initDatabase },
    { default: casesRouter },
    { default: researchRouter },
    { default: studyWriteRouter },
    { default: writeFlowRouter },
    { default: manuscriptReviewRouter },
    { promptSetForCase },
    { default: authRouter },
    { default: adminRouter },
    { attachAuth },
    { mountAccessGates },
    { __setMailSenderForTests },
    { UserModel },
    { hashPassword, newId, verifyPassword },
    { tooManyAttempts, __resetRateLimitsForTests },
    mongooseModule
  ] = await Promise.all([
    import('../../src/db/schema'),
    import('../../src/routes/cases'),
    import('../../src/routes/research'),
    import('../../src/routes/studyWrite'),
    import('../../src/routes/writeFlow'),
    import('../../src/routes/manuscriptReview'),
    import('../../src/llm/promptSets'),
    import('../../src/routes/auth'),
    import('../../src/routes/admin'),
    import('../../src/auth/session'),
    import('../../src/auth/caseAccess'),
    import('../../src/auth/mailer'),
    import('../../src/auth/models'),
    import('../../src/auth/crypto'),
    import('../../src/auth/rateLimit'),
    import('mongoose')
  ]);
  const mongoose = mongooseModule.default;

  // ---------------------------------------------------------------- DB 없이 확인되는 것
  const hashed = await hashPassword('correct horse');
  assert.ok(hashed.startsWith('scrypt$'));
  assert.ok(!hashed.includes('correct horse'));
  assert.equal(await verifyPassword('correct horse', hashed), true);
  assert.equal(await verifyPassword('wrong horse', hashed), false);
  assert.equal(await verifyPassword('x', 'not-a-hash'), false);

  __resetRateLimitsForTests();
  assert.equal(tooManyAttempts('k', 2, 1000), false);
  assert.equal(tooManyAttempts('k', 2, 1000), false);
  assert.equal(tooManyAttempts('k', 2, 1000), true);
  __resetRateLimitsForTests();

  // ---------------------------------------------------------------- 서버
  await initDatabase();
  await mongoose.connection.dropDatabase();
  await UserModel.syncIndexes();

  const sentMails: Array<{ to: string; subject: string; text: string }> = [];
  __setMailSenderForTests((mail) => {
    sentMails.push(mail);
  });
  const lastCodeFor = (email: string) => {
    const mail = [...sentMails].reverse().find((item) => item.to === email && /인증 코드: \d{6}/.test(item.text));
    assert.ok(mail, `no code mail for ${email}`);
    return mail!.text.match(/인증 코드: (\d{6})/)![1];
  };

  const app = express();
  app.use(express.json());
  app.use('/api', attachAuth);
  app.use('/api/auth', authRouter);
  app.use('/api/admin', adminRouter);
  mountAccessGates(app);
  app.use('/api/cases', casesRouter);
  app.use('/api/research', researchRouter);
  app.use('/api/study-write', studyWriteRouter);
  app.use('/api/write-flow', writeFlowRouter);
  app.use('/api/manuscript-review', manuscriptReviewRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

  /** 쿠키를 들고 다니는 요청자 하나 = 브라우저 하나 */
  function client() {
    let cookie = '';
    return async (method: string, path: string, body?: unknown) => {
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      const setCookie = response.headers.get('set-cookie');
      if (setCookie) {
        assert.match(setCookie, /HttpOnly/);
        assert.match(setCookie, /SameSite=Lax/);
        const pair = setCookie.split(';')[0];
        cookie = pair.endsWith('=') ? '' : pair;
      }
      const isJson = (response.headers.get('content-type') || '').includes('json');
      return { status: response.status, data: isJson ? ((await response.json()) as any) : null };
    };
  }

  try {
    const anonymous = client();
    const alice = client();
    const bob = client();
    const admin = client();

    const signup = (overrides: Record<string, unknown> = {}) => ({
      name: '김가입',
      phone: '010-1234-5678',
      affiliation: '시험대학교 한의과대학',
      email: 'Alice@Example.com',
      password: 'alice-password-1',
      consent: true,
      ...overrides
    });

    // ---------------------------------------------------------------- 가입 입력 확인
    assert.equal((await anonymous('GET', '/auth/me')).data.user, null);
    assert.equal((await alice('POST', '/auth/signup', signup({ consent: false }))).status, 400);
    assert.equal((await alice('POST', '/auth/signup', signup({ phone: '12' }))).status, 400);
    assert.equal((await alice('POST', '/auth/signup', signup({ email: 'not-an-email' }))).status, 400);
    assert.equal((await alice('POST', '/auth/signup', signup({ password: 'short' }))).status, 400);
    assert.equal((await alice('POST', '/auth/signup', signup({ affiliation: ' ' }))).status, 400);
    assert.equal(sentMails.length, 0);

    // ---------------------------------------------------------------- 가입 → 코드 메일
    const signedUp = await alice('POST', '/auth/signup', signup());
    assert.equal(signedUp.status, 200);
    assert.equal(signedUp.data.email, 'alice@example.com');
    assert.equal(JSON.stringify(signedUp.data).match(/\d{6}/), null, '응답에 코드가 들어가면 안 된다');
    const aliceCode = lastCodeFor('alice@example.com');

    const stored: any = await UserModel.findOne({ email: 'alice@example.com' }).lean().exec();
    assert.equal(stored.status, 'pending_email');
    assert.equal(stored.role, 'user');
    assert.ok(!JSON.stringify(stored).includes('alice-password-1'), '비밀번호 원문을 저장하면 안 된다');

    // 인증 전에는 로그인되지 않는다
    const earlyLogin = await alice('POST', '/auth/login', { email: 'alice@example.com', password: 'alice-password-1' });
    assert.equal(earlyLogin.status, 403);
    assert.equal(earlyLogin.data.code, 'EMAIL_NOT_VERIFIED');

    // 바로 다시 받으려 하면 기다리라고 한다
    assert.equal((await alice('POST', '/auth/resend-code', { email: 'alice@example.com' })).status, 429);

    // 틀린 코드, 맞는 코드
    const wrongCode = aliceCode === '000000' ? '000001' : '000000';
    assert.equal((await alice('POST', '/auth/verify-email', { email: 'alice@example.com', code: wrongCode })).status, 400);
    const verified = await alice('POST', '/auth/verify-email', { email: 'alice@example.com', code: aliceCode });
    assert.equal(verified.status, 200);
    assert.equal(verified.data.status, 'pending_approval');
    // 쓴 코드는 다시 쓸 수 없다
    assert.equal((await alice('POST', '/auth/verify-email', { email: 'alice@example.com', code: aliceCode })).status, 400);

    // 승인 전에는 로그인되지 않는다
    const pendingLogin = await alice('POST', '/auth/login', { email: 'alice@example.com', password: 'alice-password-1' });
    assert.equal(pendingLogin.status, 403);
    assert.equal(pendingLogin.data.code, 'PENDING_APPROVAL');
    // 같은 이메일로 다시 가입할 수 없다
    assert.equal((await bob('POST', '/auth/signup', signup())).status, 409);

    // ---------------------------------------------------------------- 관리자
    await UserModel.create({
      id: newId('user'),
      email: 'admin@example.com',
      name: '관리자',
      phone: '-',
      affiliation: '-',
      passwordHash: await hashPassword('admin-password-1'),
      status: 'approved',
      role: 'admin',
      createdAt: new Date()
    });
    assert.equal((await anonymous('GET', '/admin/users')).status, 401);
    assert.equal((await admin('POST', '/auth/login', { email: 'admin@example.com', password: 'nope-nope' })).status, 401);
    const adminLogin = await admin('POST', '/auth/login', { email: 'admin@example.com', password: 'admin-password-1' });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.data.user.role, 'admin');
    assert.equal(JSON.stringify(adminLogin.data).includes('passwordHash'), false);

    const members = await admin('GET', '/admin/users');
    assert.equal(members.status, 200);
    const aliceMember = members.data.users.find((user: any) => user.email === 'alice@example.com');
    assert.equal(aliceMember.status, 'pending_approval');
    assert.equal(aliceMember.name, '김가입');
    assert.equal(aliceMember.phone, '010-1234-5678');
    assert.equal(aliceMember.affiliation, '시험대학교 한의과대학');
    assert.equal(JSON.stringify(members.data).includes('scrypt$'), false, '회원 목록에 비밀번호 해시가 나가면 안 된다');

    assert.equal((await admin('POST', `/admin/users/${aliceMember.id}/approve`)).status, 200);
    assert.ok(sentMails.some((mail) => mail.to === 'alice@example.com' && mail.subject.includes('승인')));

    // ---------------------------------------------------------------- 로그인
    const aliceLogin = await alice('POST', '/auth/login', { email: 'ALICE@example.com', password: 'alice-password-1' });
    assert.equal(aliceLogin.status, 200);
    assert.equal((await alice('GET', '/auth/me')).data.user.email, 'alice@example.com');
    // 회원은 관리자 API 를 못 쓴다
    assert.equal((await alice('GET', '/admin/users')).status, 403);

    // 두 번째 회원
    assert.equal((await bob('POST', '/auth/signup', signup({ email: 'bob@example.com', name: '박둘째', password: 'bob-password-1' }))).status, 200);
    assert.equal((await bob('POST', '/auth/verify-email', { email: 'bob@example.com', code: lastCodeFor('bob@example.com') })).status, 200);
    const bobId = (await UserModel.findOne({ email: 'bob@example.com' }).lean().exec() as any).id;
    assert.equal((await admin('POST', `/admin/users/${bobId}/approve`)).status, 200);
    assert.equal((await bob('POST', '/auth/login', { email: 'bob@example.com', password: 'bob-password-1' })).status, 200);

    // ---------------------------------------------------------------- 사례 주인 구분
    const visits = [{ type: '초진', date: '2026-11-02', soapText: 'S: 요통 3일. O: 압통(+). A: 요통. P: 침치료.' }];
    // 로그인 없이는 일반 사례를 만들 수 없다
    const anonymousCreate = await anonymous('POST', '/cases', { visits, mode: 'write', title: '익명' });
    assert.equal(anonymousCreate.status, 401);
    assert.equal(anonymousCreate.data.code, 'AUTH_REQUIRED');

    const created = await alice('POST', '/cases', { visits, mode: 'write', title: '앨리스의 사례' });
    assert.equal(created.status, 200);
    const caseId = created.data.caseId;
    const caseDoc: any = await CaseModel.findOne({ id: caseId }).lean().exec();
    assert.equal(caseDoc.ownerId, aliceMember.id);

    assert.equal((await alice('GET', `/cases/${caseId}`)).status, 200);
    assert.equal((await anonymous('GET', `/cases/${caseId}`)).status, 401);
    assert.equal((await bob('GET', `/cases/${caseId}`)).status, 403);
    assert.equal((await bob('GET', `/cases/${caseId}/sections`)).status, 403);
    assert.equal((await bob('PATCH', `/cases/${caseId}/title`, { title: '바꿈' })).status, 403);
    assert.equal((await bob('DELETE', `/cases/${caseId}`)).status, 403);

    // 관리자는 볼 수만 있다
    assert.equal((await admin('GET', `/cases/${caseId}`)).status, 200);
    assert.equal((await admin('PATCH', `/cases/${caseId}/title`, { title: '관리자가 바꿈' })).status, 403);
    assert.equal((await admin('DELETE', `/cases/${caseId}`)).status, 403);
    assert.equal(((await CaseModel.findOne({ id: caseId }).lean().exec()) as any).title, '앨리스의 사례');
    // 주인은 바꿀 수 있다
    assert.equal((await alice('PATCH', `/cases/${caseId}/title`, { title: '앨리스가 바꿈' })).status, 200);

    // 목록: 내 것만
    const aliceList = await alice('GET', '/cases?scope=mine');
    assert.deepEqual(aliceList.data.cases.map((item: any) => item.id), [caseId]);
    assert.equal((await bob('GET', '/cases?scope=mine')).data.cases.length, 0);
    assert.equal((await anonymous('GET', '/cases?scope=mine')).status, 401);
    // 없는 사례는 404 (관문이 권한 오류로 바꾸지 않는다)
    assert.equal((await alice('GET', '/cases/case_does_not_exist')).status, 404);

    // ---------------------------------------------------------------- 실험 경로는 관리자만
    // 주인 없는 사례 목록(실험 화면용)
    const anonymousOpenList = await anonymous('GET', '/cases');
    assert.equal(anonymousOpenList.status, 401);
    assert.equal(anonymousOpenList.data.code, 'AUTH_REQUIRED');
    assert.equal((await bob('GET', '/cases')).status, 403);
    assert.equal((await bob('GET', '/cases?mode=scaffold')).status, 403);
    const adminOpenList = await admin('GET', '/cases');
    assert.equal(adminOpenList.status, 200);
    assert.equal(adminOpenList.data.cases.some((item: any) => item.id === caseId), false, '회원 사례는 실험 화면 목록에 나오지 않는다');

    // 실험번호 조회
    const code = caseDoc.experiment_code;
    assert.equal((await anonymous('GET', `/research/cases/by-experiment-code/${code}`)).status, 401);
    assert.equal((await bob('GET', `/research/cases/by-experiment-code/${code}`)).status, 403);
    assert.equal((await alice('GET', `/research/cases/by-experiment-code/${code}`)).status, 403);
    assert.equal((await admin('GET', `/research/cases/by-experiment-code/${code}`)).status, 200);

    // 실험 사례 본문, 실험용 Write 경로
    assert.equal((await anonymous('GET', '/cases/study/template')).status, 401);
    assert.equal((await alice('GET', '/cases/study/template')).status, 403);
    assert.equal((await admin('GET', '/cases/study/template')).status, 200);
    assert.equal((await anonymous('POST', '/cases/study/start', { mode: 'scaffold', experimentCode: 'AUTHTEST-09' })).status, 401);
    assert.equal((await anonymous('GET', '/study-write/presets')).status, 401);
    assert.equal((await alice('GET', '/study-write/presets')).status, 403);
    assert.equal((await admin('GET', '/study-write/presets')).status, 200);

    // 연구 세션 사례 만들기: 관리자만, 주인은 붙지 않는다
    const studyBody = (experimentCode: string) => ({
      visits,
      mode: 'scaffold',
      title: '실험 사례',
      experimentCode,
      metadata: { sessionId: `session_${experimentCode}`, participantCode: experimentCode, experimentCode }
    });
    const anonymousStudyCreate = await anonymous('POST', '/cases', studyBody('AUTHTEST-01'));
    assert.equal(anonymousStudyCreate.status, 401);
    assert.equal(anonymousStudyCreate.data.code, 'AUTH_REQUIRED');
    assert.equal((await alice('POST', '/cases', studyBody('AUTHTEST-01'))).status, 403);
    assert.equal(await CaseModel.countDocuments({ experiment_code: 'AUTHTEST-01' }), 0);

    const studyCreated = await admin('POST', '/cases', studyBody('AUTHTEST-01'));
    assert.equal(studyCreated.status, 200);
    const studyCaseId = studyCreated.data.caseId;
    assert.equal(((await CaseModel.findOne({ id: studyCaseId }).lean().exec()) as any).ownerId ?? null, null);

    // 주인 없는 사례(실험 사례): 관리자만 열고 고친다
    assert.equal((await anonymous('GET', `/cases/${studyCaseId}`)).status, 401);
    assert.equal((await alice('GET', `/cases/${studyCaseId}`)).status, 403);
    assert.equal((await alice('PATCH', `/cases/${studyCaseId}/title`, { title: '회원이 바꿈' })).status, 403);
    assert.equal((await anonymous('PATCH', `/cases/${studyCaseId}/title`, { title: '익명이 바꿈' })).status, 401);
    assert.equal((await admin('GET', `/cases/${studyCaseId}`)).status, 200);
    assert.equal((await admin('PATCH', `/cases/${studyCaseId}/title`, { title: '실험 사례 2' })).status, 200);
    assert.equal(((await CaseModel.findOne({ id: studyCaseId }).lean().exec()) as any).title, '실험 사례 2');
    assert.equal((await admin('GET', '/cases?mode=scaffold')).data.cases.some((item: any) => item.id === studyCaseId), true);
    assert.equal((await admin('GET', '/research/cases/by-experiment-code/AUTHTEST-01')).status, 200);
    assert.equal((await anonymous('GET', '/research/cases/by-experiment-code/AUTHTEST-01')).status, 401);

    // 로그인 도입 전에 만든 사례(주인 칸 자체가 없음)도 관리자만 연다
    await CaseModel.collection.insertOne({
      id: 'case_legacy_authtest',
      experiment_code: 'AUTHTEST-LEGACY',
      mode: 'write',
      title: '예전 사례',
      visits,
      createdAt: new Date()
    });
    assert.equal((await anonymous('GET', '/cases/case_legacy_authtest')).status, 401);
    assert.equal((await alice('GET', '/cases/case_legacy_authtest')).status, 403);
    assert.equal((await admin('GET', '/cases/case_legacy_authtest')).status, 200);

    // ---------------------------------------------------------------- 일반 Write 의 질의응답 흐름 (/api/write-flow)
    // 예시 사례는 가상환자 한 건만 (전문가가 준 실제 환자 기록은 회원에게 나가지 않는다)
    assert.equal((await anonymous('GET', '/write-flow/presets')).status, 401);
    const samplePresets = await alice('GET', '/write-flow/presets');
    assert.equal(samplePresets.status, 200);
    assert.deepEqual(samplePresets.data.presets.map((item: any) => item.id), ['virtual-68f-neuropsychiatry']);
    assert.equal((await alice('GET', '/write-flow/presets/virtual-68f-neuropsychiatry')).status, 200);
    assert.equal((await alice('GET', '/write-flow/presets/some-expert-record')).status, 404);

    // 주인이 질의응답을 시작하면 상태가 writeFlow 칸에 저장된다. studyWrite 칸은 만들지 않는다
    // (만들면 그 사례가 실험용 Write 로 취급되어 고정 프롬프트·가벼운 이름 규칙이 쓰인다).
    assert.equal((await anonymous('POST', `/write-flow/cases/${caseId}/interview/start`, {})).status, 401);
    assert.equal((await bob('POST', `/write-flow/cases/${caseId}/interview/start`, {})).status, 403);
    assert.equal((await bob('GET', `/write-flow/cases/${caseId}/interview`)).status, 403);
    const flowStart = await alice('POST', `/write-flow/cases/${caseId}/interview/start`, {
      inputSource: { source: 'preset', visitCount: 1, presetId: 'virtual-68f-neuropsychiatry' }
    });
    assert.equal(flowStart.status, 200);
    assert.equal(flowStart.data.interview.rounds.length, 1);
    assert.equal(flowStart.data.interview.rounds[0].questions.length, 3);
    const flowDoc: any = await CaseModel.findOne({ id: caseId }).lean().exec();
    assert.equal(flowDoc.writeFlow.rounds.length, 1);
    assert.equal(flowDoc.studyWrite ?? null, null);
    assert.equal(flowDoc.writeFlow.analysisSource ?? null, null, '미리 돌린 실험용 분석을 복사하지 않는다');
    assert.equal(promptSetForCase(flowDoc), 'write');

    const firstQuestionId = flowStart.data.interview.rounds[0].questions[0].id;
    const flowAnswer = await alice('POST', `/write-flow/cases/${caseId}/interview/answer`, {
      questionId: firstQuestionId,
      answer: '경과를 보여 주려고 합니다.'
    });
    assert.equal(flowAnswer.status, 200);
    const answeredDoc: any = await CaseModel.findOne({ id: caseId }).lean().exec();
    assert.equal(answeredDoc.writeFlow.rounds[0].questions[0].status, 'answered');
    assert.equal(answeredDoc.studyWrite ?? null, null);

    // 관리자는 회원의 흐름을 볼 수만 있다
    assert.equal((await admin('GET', `/write-flow/cases/${caseId}/interview`)).status, 200);
    assert.equal((await admin('GET', `/write-flow/cases/${caseId}/interview`)).data.interview.rounds.length, 1);
    assert.equal(
      (await admin('POST', `/write-flow/cases/${caseId}/interview/answer`, { questionId: firstQuestionId, answer: '관리자가 바꿈' })).status,
      403
    );
    assert.equal(((await CaseModel.findOne({ id: caseId }).lean().exec()) as any).writeFlow.rounds[0].questions[0].answer, '경과를 보여 주려고 합니다.');
    // 실험용 경로로 회원 사례를 열면 실험용 상태가 없는 것으로 보인다(일반 흐름의 상태가 섞이지 않는다)
    assert.equal((await admin('GET', `/study-write/cases/${caseId}/interview`)).data.interview.rounds.length, 0);
    assert.equal((await alice('GET', `/study-write/cases/${caseId}/interview`)).status, 403);

    // 주인 없는 사례(실험 사례)는 일반 흐름 경로로 받지 않는다. 실험용 경로에서는 전과 같이 studyWrite 칸에 저장된다.
    assert.equal((await admin('POST', `/write-flow/cases/${studyCaseId}/interview/start`, {})).status, 404);
    await CaseModel.collection.insertOne({
      id: 'case_studywrite_authtest',
      experiment_code: 'AUTHTEST-SW',
      mode: 'write',
      title: '실험용 Write 사례',
      visits,
      researchState: { studyMode: false, sessionId: 'session_authtest_sw', interactionEvents: [] },
      createdAt: new Date()
    });
    assert.equal((await admin('POST', '/study-write/cases/case_studywrite_authtest/interview/start', {})).status, 200);
    const studyWriteDoc: any = await CaseModel.findOne({ id: 'case_studywrite_authtest' }).lean().exec();
    assert.equal(studyWriteDoc.studyWrite.rounds.length, 1);
    assert.equal(studyWriteDoc.writeFlow ?? null, null);
    assert.equal(promptSetForCase(studyWriteDoc), 'studyWrite');

    // ---------------------------------------------------------------- 작업 내역 (write_activity_logs)
    // 직접 편집과 실패한 요청도 남는다. 내역은 응답을 보낸 뒤에 저장되므로 잠깐 기다린다.
    const manualEdit = await alice('PUT', `/write-flow/cases/${caseId}/sections/TITLE/draft`, { draftText: '요통 환자 1례: 증례보고' });
    assert.equal(manualEdit.status, 200);
    assert.equal((await alice('POST', `/write-flow/cases/${caseId}/interview/answer`, { questionId: 'no-such-question', answer: 'x' })).status, 400);
    const waitForActivity = async (filter: Record<string, unknown>, count: number) => {
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const rows: any[] = await WriteActivityModel.find(filter).sort({ at: 1 }).lean().exec();
        if (rows.length >= count) return rows;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return (await WriteActivityModel.find(filter).sort({ at: 1 }).lean().exec()) as any[];
    };
    const flowActivity = await waitForActivity({ caseId }, 4);
    assert.deepEqual(
      flowActivity.map((item) => item.type),
      ['interview_start', 'interview_answer', 'manual_edit', 'interview_answer']
    );
    assert.ok(flowActivity.every((item) => item.flow === 'general'));
    assert.equal(flowActivity[1].request.answer, '경과를 보여 주려고 합니다.');
    assert.match(flowActivity[1].request.question, /증례보고로 쓰려는 이유/);
    assert.equal(flowActivity[2].sectionId, 'TITLE');
    assert.equal(flowActivity[2].request.draftText, '요통 환자 1례: 증례보고');
    assert.equal(flowActivity[2].result.version, 1);
    assert.equal(flowActivity[3].ok, false);
    assert.equal(flowActivity[3].status, 400);
    // 관리자가 막힌 요청(403)은 관문에서 끝나므로 내역에 남지 않는다. 조회(GET)도 남기지 않는다.
    assert.equal(await WriteActivityModel.countDocuments({ caseId, status: 403 }), 0);
    // 실험용 경로의 내역은 flow 가 study 다
    const studyActivity = await waitForActivity({ caseId: 'case_studywrite_authtest' }, 1);
    assert.deepEqual(studyActivity.map((item) => [item.type, item.flow]), [['interview_start', 'study']]);

    // 관리자 열람: 질의응답 흐름의 질문·답, 초안 버전, 작업 내역이 보인다
    const flowDetail = await admin('GET', `/admin/cases/${caseId}`);
    assert.equal(flowDetail.data.case.flowStage, 'draft');
    assert.equal(flowDetail.data.flow.interview[0].answer, '경과를 보여 주려고 합니다.');
    assert.deepEqual(
      flowDetail.data.flow.draftHistory.map((item: any) => [item.sectionId, item.versions.map((version: any) => version.source)]),
      [['TITLE', ['manual']]]
    );
    assert.equal(flowDetail.data.activity.length, 4);
    assert.equal(flowDetail.data.activity[2].type, 'manual_edit');
    assert.equal((await admin('GET', `/admin/cases/${caseId}/docx`)).status, 200, '초안이 있으면 흐름의 Word 를 받는다');
    // 아래의 관리자 열람 확인은 질의응답 흐름을 쓰지 않은 사례(그 전의 일반 Write)를 기준으로 한다.
    await CaseModel.updateOne({ id: caseId }, { $set: { writeFlow: null } }).exec();
    assert.equal((await admin('GET', `/admin/cases/${caseId}`)).data.flow, null);

    // ---------------------------------------------------------------- 원고 리뷰: 섹션을 바꾸면 변경 이력이 남는다
    // 올리기와 평가는 LLM 을 부르므로 여기서는 리뷰 문서를 직접 넣고, 섹션 바꾸기(평가 없이)만 확인한다.
    await ManuscriptReviewModel.create({
      id: 'mreview_authtest',
      ownerId: aliceMember.id,
      sourceType: 'imported_manuscript',
      fileName: 'authtest.docx',
      parseStatus: 'REVIEWED',
      rawText: 'A 52-year-old man. He received acupuncture.',
      blocks: [{ blockId: 'block_1', blockType: 'paragraph', text: 'A 52-year-old man. He received acupuncture.', order: 0 }],
      sectionCandidates: [
        {
          candidateId: 'cand_1',
          blockIds: ['block_1'],
          detectedText: 'A 52-year-old man.',
          matchedSection: 'PATIENT_INFORMATION',
          confirmedSection: 'PATIENT_INFORMATION',
          confidence: 0.9,
          matchBasis: 'semantic',
          needsUserConfirmation: false,
          candidateSections: ['PATIENT_INFORMATION'],
          status: 'CONFIRMED',
          order: 0
        },
        {
          candidateId: 'cand_2',
          blockIds: ['block_1'],
          detectedText: 'He received acupuncture.',
          matchedSection: 'FOLLOW_UP_OUTCOMES',
          confirmedSection: 'FOLLOW_UP_OUTCOMES',
          confidence: 0.6,
          matchBasis: 'semantic',
          needsUserConfirmation: true,
          candidateSections: ['FOLLOW_UP_OUTCOMES', 'THERAPEUTIC_INTERVENTIONS'],
          status: 'CONFIRMED',
          order: 1
        }
      ],
      sectionMapping: { mode: 'content' },
      sectionTextsBySection: {},
      reviewResults: null,
      manualConfirmationRequired: false
    });
    assert.equal((await anonymous('GET', '/manuscript-review/mreview_authtest/history')).status, 401);
    assert.equal((await bob('GET', '/manuscript-review/mreview_authtest/history')).status, 403);
    assert.deepEqual((await alice('GET', '/manuscript-review/mreview_authtest/history')).data.events, []);

    const reassigned = await alice('POST', '/manuscript-review/mreview_authtest/sections/cand_2/confirm', {
      sectionId: 'THERAPEUTIC_INTERVENTIONS',
      rerun: false
    });
    assert.equal(reassigned.status, 200);
    assert.equal(reassigned.data.review.parseStatus, 'REVIEW_READY', '평가는 다시 돌리지 않고 지정만 바뀐다');
    assert.equal(reassigned.data.review.sectionTextsBySection.THERAPEUTIC_INTERVENTIONS, 'He received acupuncture.');
    // 같은 섹션으로 다시 지정하면 이력이 늘지 않는다
    await alice('POST', '/manuscript-review/mreview_authtest/sections/cand_2/confirm', { sectionId: 'THERAPEUTIC_INTERVENTIONS', rerun: false });
    // CARE 본문이 아니라고 뺀다
    assert.equal((await alice('POST', '/manuscript-review/mreview_authtest/sections/cand_1/reject', { rerun: false })).status, 200);

    const reviewEvents = (await alice('GET', '/manuscript-review/mreview_authtest/history')).data.events;
    assert.deepEqual(
      reviewEvents.map((event: any) => [event.type, event.detail.from, event.detail.to]),
      [
        ['section_change', 'FOLLOW_UP_OUTCOMES', 'THERAPEUTIC_INTERVENTIONS'],
        ['section_change', 'PATIENT_INFORMATION', 'NOT_CARE']
      ]
    );
    assert.equal(reviewEvents[0].detail.text, 'He received acupuncture.');
    assert.equal(reviewEvents[0].actorId, aliceMember.id);
    const storedLog: any = await ManuscriptReviewLogModel.findOne({ reviewId: 'mreview_authtest' }).sort({ at: 1 }).lean().exec();
    assert.equal(storedLog.detail.previousBasis, 'semantic');
    assert.equal(storedLog.detail.previousConfidence, 0.6);
    // 관리자도 이력을 본다
    assert.equal((await admin('GET', '/manuscript-review/mreview_authtest/history')).data.events.length, 2);

    // ---------------------------------------------------------------- 관리자 열람
    const refreshedMembers = await admin('GET', '/admin/users');
    assert.equal(refreshedMembers.data.users.find((user: any) => user.id === aliceMember.id).caseCount, 1);
    const aliceCases = await admin('GET', `/admin/users/${aliceMember.id}/cases`);
    assert.deepEqual(aliceCases.data.cases.map((item: any) => item.id), [caseId]);
    assert.equal(aliceCases.data.cases[0].visitCount, 1);
    assert.equal(aliceCases.data.cases[0].title, '앨리스가 바꿈');

    const detail = await admin('GET', `/admin/cases/${caseId}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.data.owner.email, 'alice@example.com');
    assert.equal(detail.data.visits.length, 1);
    assert.match(detail.data.visits[0].soapText, /요통 3일/);
    assert.deepEqual(detail.data.interactions, []);
    assert.equal((await alice('GET', `/admin/cases/${caseId}`)).status, 403);
    assert.equal((await anonymous('GET', `/admin/cases/${caseId}/docx`)).status, 401);

    const docx = await fetch(`${baseUrl}/admin/cases/${caseId}/docx`, {
      headers: { Cookie: (await adminCookie()) }
    });
    assert.equal(docx.status, 200);
    assert.match(docx.headers.get('content-type') || '', /wordprocessingml/);
    assert.ok((await docx.arrayBuffer()).byteLength > 1000);
    // 관리자가 받아도 회원의 내보내기 기록에는 남지 않는다
    assert.equal((((await CaseModel.findOne({ id: caseId }).lean().exec()) as any).exportLogs || []).length, 0);

    async function adminCookie() {
      // 관리자 요청자의 쿠키를 꺼내 쓰기 위해 한 번 더 로그인한다(같은 계정의 두 번째 세션)
      const response = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@example.com', password: 'admin-password-1' })
      });
      return (response.headers.get('set-cookie') || '').split(';')[0];
    }

    // ---------------------------------------------------------------- 이용 중지
    assert.equal((await admin('POST', `/admin/users/${bobId}/reject`)).status, 200);
    assert.equal((await bob('GET', '/auth/me')).data.user, null, '중지되면 열려 있던 세션도 끊긴다');
    assert.equal((await bob('POST', '/auth/login', { email: 'bob@example.com', password: 'bob-password-1' })).data.code, 'REJECTED');
    const adminSelf = refreshedMembers.data.users.find((user: any) => user.email === 'admin@example.com');
    assert.equal((await admin('POST', `/admin/users/${adminSelf.id}/reject`)).status, 400);

    // ---------------------------------------------------------------- 비밀번호 재설정
    assert.equal((await anonymous('POST', '/auth/password-reset/request', { email: 'nobody@example.com' })).status, 200);
    assert.equal(sentMails.some((mail) => mail.to === 'nobody@example.com'), false);
    assert.equal((await anonymous('POST', '/auth/password-reset/request', { email: 'alice@example.com' })).status, 200);
    const resetCode = lastCodeFor('alice@example.com');
    assert.equal(
      (await anonymous('POST', '/auth/password-reset/confirm', { email: 'alice@example.com', code: resetCode, password: 'short' })).status,
      400
    );
    assert.equal(
      (await anonymous('POST', '/auth/password-reset/confirm', { email: 'alice@example.com', code: resetCode, password: 'alice-password-2' })).status,
      200
    );
    assert.equal((await alice('GET', '/auth/me')).data.user, null, '비밀번호를 바꾸면 기존 세션이 끊긴다');
    assert.equal((await alice('POST', '/auth/login', { email: 'alice@example.com', password: 'alice-password-1' })).status, 401);
    assert.equal((await alice('POST', '/auth/login', { email: 'alice@example.com', password: 'alice-password-2' })).status, 200);

    // ---------------------------------------------------------------- 로그아웃
    assert.equal((await alice('POST', '/auth/logout')).status, 200);
    assert.equal((await alice('GET', '/auth/me')).data.user, null);
    assert.equal((await alice('GET', `/cases/${caseId}`)).status, 401);

    console.log('auth flow integration test passed');
  } finally {
    __setMailSenderForTests(null);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
