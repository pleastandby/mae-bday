import { exec } from 'child_process';

const AUTH_SERVER_URL = process.env.AUTH_SERVER_URL || 'http://localhost:4000';

function openBrowser(url) {
  const start = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start ""' : 'xdg-open';
  exec(`${start} "${url}"`);
}

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function authenticateDesktopApp() {
  console.log('💻 Locally Running Desktop App — Starting Authentication\n');

  try {
    const initRes = await fetch(`${AUTH_SERVER_URL}/api/auth/device/code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        app_name: 'Mae Local Desktop Client',
        platform: `${process.platform} (${process.arch})`
      })
    });

    const {
      device_code,
      user_code,
      verification_uri_complete,
      expires_in,
      interval = 2
    } = await initRes.json();

    console.log(`🔑 USER CODE: ${user_code}`);
    console.log(`🌐 Opening Web Portal: ${verification_uri_complete}\n`);

    openBrowser(verification_uri_complete);

    const startTime = Date.now();
    let authToken = null;
    let authUser = null;
    let pollCount = 0;

    while (Date.now() - startTime < expires_in * 1000) {
      await sleep(interval * 1000);
      pollCount++;

      const pollRes = await fetch(`${AUTH_SERVER_URL}/api/auth/device/poll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_code })
      });

      const pollData = await pollRes.json();

      if (pollData.status === 'pending') {
        process.stdout.write(`\r⏳ [Poll #${pollCount}] Waiting for approval in portal...`);
        continue;
      }

      if (pollData.status === 'approved') {
        authToken = pollData.access_token;
        authUser = pollData.user;
        console.log('\n\n✅ ACCESS GRANTED!');
        break;
      }

      if (pollData.status === 'denied' || pollData.error) {
        throw new Error(pollData.error_description || pollData.error);
      }
    }

    if (!authToken) throw new Error('Code expired.');

    console.log(`🎉 Authenticated: ${authUser.name} <${authUser.email}>`);
    console.log(`🎫 Token: ${authToken}`);

    const verifyRes = await fetch(`${AUTH_SERVER_URL}/api/auth/verify`, {
      headers: { 'Authorization': `Bearer ${authToken}` }
    });
    const verifyData = await verifyRes.json();
    console.log('✅ Server Verification:', verifyData.valid ? 'VALID' : 'INVALID');

  } catch (error) {
    console.error('\n❌ Authentication failed:', error.message);
  }
}

authenticateDesktopApp();
