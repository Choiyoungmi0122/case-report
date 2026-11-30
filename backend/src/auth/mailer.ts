import nodemailer from 'nodemailer';

/**
 * 메일 발송. SMTP 설정은 환경 변수로 받는다(backend/.env):
 *   SMTP_HOST, SMTP_PORT(기본 587), SMTP_USER, SMTP_PASS, MAIL_FROM(없으면 SMTP_USER)
 *
 * 설정이 없을 때:
 *  - 운영(NODE_ENV=production)에서는 보내지 못했다고 알린다(가입이 조용히 막히지 않게).
 *  - 그 밖(개발)에서는 메일 내용을 서버 콘솔에 찍는다. 인증 코드를 응답으로 돌려주지는 않는다.
 */
export class MailNotConfiguredError extends Error {
  constructor() {
    super('메일 발송 설정이 없어 인증 메일을 보내지 못했습니다. 관리자에게 문의해 주세요.');
  }
}

let transporter: nodemailer.Transporter | null = null;
let testSender: ((mail: { to: string; subject: string; text: string }) => Promise<void> | void) | null = null;

/** 테스트에서 실제 발송을 가로챈다 */
export function __setMailSenderForTests(sender: typeof testSender) {
  testSender = sender;
}

export function isMailConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

function getTransporter(): nodemailer.Transporter {
  if (!transporter) {
    const port = Number(process.env.SMTP_PORT || 587);
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
    });
  }
  return transporter;
}

export async function sendMail(mail: { to: string; subject: string; text: string }): Promise<void> {
  if (testSender) {
    await testSender(mail);
    return;
  }
  if (!isMailConfigured()) {
    if (process.env.NODE_ENV === 'production') throw new MailNotConfiguredError();
    console.log(`[mail:개발용 출력] to=${mail.to}\n  제목: ${mail.subject}\n  ${mail.text.replace(/\n/g, '\n  ')}`);
    return;
  }
  await getTransporter().sendMail({
    from: process.env.MAIL_FROM || process.env.SMTP_USER,
    to: mail.to,
    subject: mail.subject,
    text: mail.text
  });
}

const APP_NAME = '증례보고 작성 도구';

export function buildCodeMail(purpose: 'signup' | 'reset', code: string, minutes: number) {
  const what = purpose === 'signup' ? '회원가입 이메일 인증' : '비밀번호 재설정';
  return {
    subject: `[${APP_NAME}] ${what} 코드 ${code}`,
    text: [
      `${APP_NAME} ${what} 코드입니다.`,
      '',
      `인증 코드: ${code}`,
      '',
      `${minutes}분 안에 화면에 입력해 주세요.`,
      '본인이 요청하지 않았다면 이 메일을 무시하셔도 됩니다.'
    ].join('\n')
  };
}

export function buildApprovalRequestMail(user: { name: string; affiliation: string; email: string }) {
  return {
    subject: `[${APP_NAME}] 가입 승인 요청: ${user.name}`,
    text: [
      '새 회원이 이메일 인증을 마치고 승인을 기다리고 있습니다.',
      '',
      `이름: ${user.name}`,
      `소속: ${user.affiliation}`,
      `이메일: ${user.email}`,
      '',
      '관리자 화면(/admin)에서 승인하거나 거절해 주세요.'
    ].join('\n')
  };
}

export function buildApprovedMail(name: string) {
  return {
    subject: `[${APP_NAME}] 가입이 승인되었습니다`,
    text: [`${name}님, 가입이 승인되었습니다.`, '', '이제 가입한 이메일과 비밀번호로 로그인하실 수 있습니다.'].join('\n')
  };
}
