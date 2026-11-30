/**
 * 관리자 계정을 만든다(또는 이미 있는 회원을 관리자로 올린다).
 *
 *   npm run admin:create -- --email admin@example.com --name 홍길동 [--phone 010-0000-0000] [--affiliation 대학]
 *
 * 비밀번호는 실행한 터미널에서 직접 입력한다(화면에 보이지 않음). 명령줄 인자로 받지 않는다:
 * 명령 기록에 남기 때문이다. 이미 있는 회원이면 비밀번호를 비워 두고 Enter 를 누르면 그대로 둔다.
 *
 * backend/.env 의 MONGODB_URI 가 가리키는 DB 에 쓴다.
 */
import mongoose from 'mongoose';
import readline from 'readline';
import { hashPassword, newId } from '../src/auth/crypto';
import { UserModel } from '../src/auth/models';

function readArg(name: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? String(process.argv[index + 1] || '').trim() : '';
}

function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const output = process.stdout;
    let muted = false;
    (rl as any)._writeToOutput = (text: string) => {
      if (!muted) output.write(text);
    };
    rl.question(question, (answer) => {
      rl.close();
      output.write('\n');
      resolve(answer);
    });
    muted = true;
  });
}

async function main() {
  const email = readArg('email').toLowerCase();
  const name = readArg('name');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    throw new Error('--email 에 관리자 이메일을 주세요. 예: npm run admin:create -- --email admin@example.com --name 홍길동');
  }
  if (!process.env.MONGODB_URI) throw new Error('backend/.env 에 MONGODB_URI 가 없습니다.');

  await mongoose.connect(process.env.MONGODB_URI);
  const existing: any = await UserModel.findOne({ email }).lean().exec();

  const password = await askHidden(
    existing ? '새 비밀번호 (그대로 두려면 Enter): ' : '비밀번호 (8자 이상): '
  );
  if (!existing || password) {
    if (password.length < 8) throw new Error('비밀번호는 8자 이상이어야 합니다.');
    const again = await askHidden('비밀번호 다시 입력: ');
    if (again !== password) throw new Error('두 비밀번호가 다릅니다.');
  }

  const now = new Date();
  if (existing) {
    await UserModel.updateOne(
      { email },
      {
        $set: {
          role: 'admin',
          status: 'approved',
          emailVerifiedAt: existing.emailVerifiedAt || now,
          approvedAt: existing.approvedAt || now,
          ...(name ? { name } : {}),
          ...(password ? { passwordHash: await hashPassword(password) } : {})
        }
      }
    ).exec();
    console.log(`관리자로 올렸습니다: ${email}`);
  } else {
    if (!name) throw new Error('새 계정에는 --name 이 필요합니다.');
    await UserModel.create({
      id: newId('user'),
      email,
      name,
      phone: readArg('phone') || '-',
      affiliation: readArg('affiliation') || '-',
      passwordHash: await hashPassword(password),
      status: 'approved',
      role: 'admin',
      consentAt: now,
      createdAt: now,
      emailVerifiedAt: now,
      approvedAt: now
    });
    console.log(`관리자 계정을 만들었습니다: ${email}`);
  }
}

main()
  .catch((error) => {
    console.error(`실패: ${(error as Error).message}`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
