const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const nodemailer = require('nodemailer');
const { createBusinessCardOrderHandler } = require('../businessCardOrderServer.cjs');

function createMemoryQuery() {
  const tables = { site_settings: [], business_card_orders: [], notifications: [] };
  const matches = (row, filters = []) => filters.every(filter => String(row[filter.column] ?? '') === String(filter.value ?? ''));
  return {
    tables,
    async run(payload) {
      const rows = tables[payload.table] || (tables[payload.table] = []);
      if (payload.operation === 'select') {
        let data = rows.filter(row => matches(row, payload.filters));
        for (const order of payload.orders || []) {
          data = [...data].sort((left, right) => String(left[order.column]).localeCompare(String(right[order.column])) * (order.ascending ? 1 : -1));
        }
        if (payload.singleMode) return { data: data[0] || null };
        return { data };
      }
      if (payload.operation === 'insert') {
        const inserted = { ...payload.values };
        rows.push(inserted);
        return { data: [inserted] };
      }
      if (payload.operation === 'update') {
        const index = rows.findIndex(row => matches(row, payload.filters));
        if (index < 0) return { data: null };
        rows[index] = { ...rows[index], ...payload.values, updated_at: new Date().toISOString() };
        return { data: rows[index] };
      }
      if (payload.operation === 'upsert') {
        const index = rows.findIndex(row => row.setting_key === payload.values.setting_key);
        if (index < 0) rows.push({ ...payload.values });
        else rows[index] = { ...rows[index], ...payload.values };
        return { data: index < 0 ? rows[rows.length - 1] : rows[index] };
      }
      throw new Error(`Unsupported operation: ${payload.operation}`);
    },
  };
}

function createResponse() {
  return {
    statusCode: 0,
    headers: {},
    payload: null,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    writeHead(statusCode, headers = {}) { this.statusCode = statusCode; Object.assign(this.headers, headers); },
    end(body) { this.payload = body ? JSON.parse(body) : null; },
  };
}

function request(method, url, cookie = '', body = {}) {
  return { method, url, headers: { cookie }, body };
}

function createBusinessCardTestContext({ mailEnabled = false } = {}) {
  const envValues = {
    DB_PROVIDER: 'local',
    BUSINESS_CARD_MAIL_ENABLED: String(mailEnabled),
    BUSINESS_CARD_SMTP_HOST: 'smtp.test.invalid',
    BUSINESS_CARD_SMTP_PORT: '587',
    BUSINESS_CARD_SMTP_SECURE: 'false',
    BUSINESS_CARD_SMTP_USER: 'test-sender@example.invalid',
    BUSINESS_CARD_SMTP_PASSWORD: 'test-password',
    BUSINESS_CARD_MAIL_FROM: 'test-sender@example.invalid',
  };
  const previousEnv = new Map(Object.keys(envValues).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(envValues)) process.env[key] = value;

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hfk-business-card-test-'));
  const memory = createMemoryQuery();
  const handler = createBusinessCardOrderHandler({
    runQuery: payload => memory.run(payload),
    withPostgresTransaction: async callback => callback({ query: async () => ({ rows: [] }) }),
    parseJsonBody: async req => req.body,
    sendJson: (res, statusCode, payload) => {
      res.writeHead(statusCode, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    },
    uploadsDir: tempRoot,
  });

  return {
    memory,
    handler,
    issueSession(user) {
      const response = createResponse();
      handler.issueSession(response, user);
      return String(response.headers['set-cookie']).split(';')[0];
    },
    async send(method, url, cookie = '', body = {}) {
      const response = createResponse();
      await handler.handle(request(method, url, cookie, body), response);
      return response;
    },
    async createOrder(cookie, { quantity = 200, cardData = {} } = {}) {
      const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
      return this.send('POST', '/api/business-card/orders', cookie, {
        cardData: {
          koreanName: '테스트직원',
          englishName: 'TEST USER',
          companyKo: '한일후지코리아(주)',
          departmentKo: '영업부',
          mobilePhone: '010-0000-0000',
          email: 'test@example.invalid',
          ...cardData,
        },
        quantity,
        imageDataUrl: `data:image/jpeg;base64,${jpeg}`,
      });
    },
    cleanup() {
      try {
        const resolvedTemp = path.resolve(tempRoot);
        if (!resolvedTemp.startsWith(path.resolve(os.tmpdir()))) throw new Error('Unsafe temp cleanup target.');
        fs.rmSync(resolvedTemp, { recursive: true, force: true });
      } finally {
        for (const [key, previousValue] of previousEnv) {
          if (previousValue === undefined) delete process.env[key];
          else process.env[key] = previousValue;
        }
      }
    },
  };
}

test('new applications retain the default and selected quantities in date-sequence history', async () => {
  const context = createBusinessCardTestContext();
  try {
    const userCookie = context.issueSession({ id: 'USER_FLOW', name: '흐름 테스트 직원', role: 'USER' });
    const koreaDateOf = value => {
      const dateParts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
      }).formatToParts(new Date(value));
      return ['year', 'month', 'day']
        .map(type => dateParts.find(part => part.type === type).value)
        .join('');
    };

    const defaultQuantityOrder = await context.createOrder(userCookie);
    const selectedQuantityOrder = await context.createOrder(userCookie, {
      quantity: 400,
      cardData: { englishName: 'SECOND TEST USER' },
    });
    const defaultOrder = defaultQuantityOrder.payload.order;
    const selectedOrder = selectedQuantityOrder.payload.order;
    const firstOrderDate = koreaDateOf(defaultOrder.created_at);
    const secondOrderDate = koreaDateOf(selectedOrder.created_at);

    assert.equal(defaultQuantityOrder.statusCode, 201);
    assert.equal(defaultOrder.id, `${firstOrderDate}-1`);
    assert.equal(defaultOrder.quantity, 200);
    assert.equal(defaultOrder.status, 'pending_approval');

    assert.equal(selectedQuantityOrder.statusCode, 201);
    assert.equal(selectedOrder.id, `${secondOrderDate}-${firstOrderDate === secondOrderDate ? 2 : 1}`);
    assert.equal(selectedOrder.quantity, 400);
    assert.equal(selectedOrder.status, 'pending_approval');

    const history = await context.send('GET', '/api/business-card/orders', userCookie);
    assert.equal(history.statusCode, 200);
    const historyById = new Map(history.payload.orders.map(order => [order.id, order]));
    assert.deepEqual([...historyById.keys()].sort(), [
      defaultOrder.id,
      selectedOrder.id,
    ].sort());
    assert.equal(historyById.get(defaultOrder.id).quantity, 200);
    assert.equal(historyById.get(selectedOrder.id).quantity, 400);
  } finally {
    context.cleanup();
  }
});

test('semi-automatic orders persist and failed mail remains retryable', async () => {
  const previousProvider = process.env.DB_PROVIDER;
  const previousMailEnabled = process.env.BUSINESS_CARD_MAIL_ENABLED;
  process.env.DB_PROVIDER = 'local';
  process.env.BUSINESS_CARD_MAIL_ENABLED = 'false';
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hfk-business-card-test-'));
  const memory = createMemoryQuery();
  const sendJson = (res, statusCode, payload) => {
    res.writeHead(statusCode, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  };
  const handler = createBusinessCardOrderHandler({
    runQuery: payload => memory.run(payload),
    withPostgresTransaction: async callback => callback({ query: async () => ({ rows: [] }) }),
    parseJsonBody: async req => req.body,
    sendJson,
    uploadsDir: tempRoot,
  });

  try {
    const userLogin = createResponse();
    handler.issueSession(userLogin, { id: 'USER1', name: '테스트직원', role: 'USER', department: '영업부', team: '영업1팀' });
    const userCookie = String(userLogin.headers['set-cookie']).split(';')[0];
    const adminLogin = createResponse();
    handler.issueSession(adminLogin, { id: 'ADMIN1', name: '관리자', role: 'ADMIN', department: '전산팀' });
    const adminCookie = String(adminLogin.headers['set-cookie']).split(';')[0];
    const otherUserLogin = createResponse();
    handler.issueSession(otherUserLogin, { id: 'USER2', name: '다른 직원', role: 'USER', department: '영업부' });
    const otherUserCookie = String(otherUserLogin.headers['set-cookie']).split(';')[0];

    const settingsResponse = createResponse();
    await handler.handle(request('POST', '/api/business-card/settings', adminCookie, {
      sendMode: 'semi_automatic', recipientEmail: 'vendor@example.com',
    }), settingsResponse);
    assert.equal(settingsResponse.statusCode, 200);
    assert.equal(settingsResponse.payload.sendMode, 'semi_automatic');

    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
    const createResponseValue = createResponse();
    await handler.handle(request('POST', '/api/business-card/orders', userCookie, {
      cardData: {
        koreanName: '테스트직원', englishName: 'TEST USER', companyKo: '한일후지코리아(주)',
        companyEn: 'WRONG COMPANY NAME',
        departmentKo: '영업1팀', mobilePhone: '010-0000-0000', email: 'user@example.com',
        addressKo: 'CUSTOM KOREAN ADDRESS 123',
        addressEn: '123, Custom Applicant Address, Busan, Korea',
        postalCode: '12345',
        website: 'wrong.example.com',
      },
      imageDataUrl: `data:image/jpeg;base64,${jpeg}`,
    }), createResponseValue);
    assert.equal(createResponseValue.statusCode, 201);
    assert.equal(createResponseValue.payload.order.status, 'pending_approval');
    assert.equal(createResponseValue.payload.order.quantity, 200);
    assert.equal(createResponseValue.payload.order.card_data.companyEn, 'HANIL-FUJI(Korea) CO., LTD.');
    assert.equal(createResponseValue.payload.order.card_data.addressKo, 'CUSTOM KOREAN ADDRESS 123');
    assert.equal(createResponseValue.payload.order.card_data.addressEn, '123, Custom Applicant Address, Busan, Korea');
    assert.equal(createResponseValue.payload.order.card_data.postalCode, '12345');
    assert.equal(createResponseValue.payload.order.card_data.website, 'www.hanil-fuji.com');
    const koreaDate = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date()).replaceAll('-', '');
    assert.equal(createResponseValue.payload.order.id, `${koreaDate}-1`);
    assert.equal(memory.tables.business_card_orders.length, 1);
    assert.ok(fs.existsSync(memory.tables.business_card_orders[0].image_path));

    const secondCreateResponse = createResponse();
    await handler.handle(request('POST', '/api/business-card/orders', userCookie, {
      cardData: {
        koreanName: 'SECOND USER', englishName: 'SECOND USER', companyKo: '(주)후지글로벌로지스틱',
        companyEn: 'WRONG COMPANY NAME',
        departmentKo: 'SALES', mobilePhone: '010-1111-1111', email: 'second@example.com',
        addressKo: 'CUSTOM KOREAN ADDRESS 456',
        addressEn: '456, Another Custom Address, Changwon, Korea',
        postalCode: '67890',
        website: 'wrong.example.com',
      },
      quantity: 400,
      imageDataUrl: `data:image/jpeg;base64,${jpeg}`,
    }), secondCreateResponse);
    assert.equal(secondCreateResponse.statusCode, 201);
    assert.equal(secondCreateResponse.payload.order.id, `${koreaDate}-2`);
    assert.equal(secondCreateResponse.payload.order.card_data.companyEn, 'Fuji Global Logistics Co., Ltd.');
    assert.equal(secondCreateResponse.payload.order.card_data.addressKo, 'CUSTOM KOREAN ADDRESS 456');
    assert.equal(secondCreateResponse.payload.order.card_data.addressEn, '456, Another Custom Address, Changwon, Korea');
    assert.equal(secondCreateResponse.payload.order.card_data.postalCode, '67890');
    assert.equal(secondCreateResponse.payload.order.card_data.website, 'www.fujiglobal.co.kr');
    assert.equal(secondCreateResponse.payload.order.quantity, 400);
    assert.equal(memory.tables.business_card_orders.length, 2);

    const thirdCreateResponse = createResponse();
    await handler.handle(request('POST', '/api/business-card/orders', userCookie, {
      cardData: {
        koreanName: 'CANCEL USER', englishName: 'CANCEL USER', companyKo: '한일후지코리아(주)',
        companyEn: 'HANIL-FUJI(Korea) CO., LTD.', departmentKo: 'SALES', mobilePhone: '010-3333-3333', email: 'cancel@example.com',
      },
      imageDataUrl: `data:image/jpeg;base64,${jpeg}`,
    }), thirdCreateResponse);
    assert.equal(thirdCreateResponse.statusCode, 201);
    assert.equal(thirdCreateResponse.payload.order.id, `${koreaDate}-3`);
    assert.equal(memory.tables.business_card_orders.length, 3);

    const invalidQuantityResponse = createResponse();
    await handler.handle(request('POST', '/api/business-card/orders', userCookie, {
      cardData: {
        koreanName: 'INVALID QUANTITY', englishName: 'INVALID QUANTITY', companyKo: '한일후지코리아(주)',
        companyEn: 'HANIL-FUJI(Korea) CO., LTD.', departmentKo: 'SALES', mobilePhone: '010-4444-4444', email: 'quantity@example.com',
      },
      quantity: 300,
      imageDataUrl: `data:image/jpeg;base64,${jpeg}`,
    }), invalidQuantityResponse);
    assert.equal(invalidQuantityResponse.statusCode, 400);
    assert.match(invalidQuantityResponse.payload.error, /수량/);
    assert.equal(memory.tables.business_card_orders.length, 3);

    const unsupportedCompanyResponse = createResponse();
    await handler.handle(request('POST', '/api/business-card/orders', userCookie, {
      cardData: {
        koreanName: 'BLOCKED USER', englishName: 'BLOCKED USER', companyKo: '(주)키토스',
        companyEn: 'KITOS CO., LTD.', departmentKo: 'TEAM', mobilePhone: '010-2222-2222', email: 'blocked@example.com',
      },
      imageDataUrl: `data:image/jpeg;base64,${jpeg}`,
    }), unsupportedCompanyResponse);
    assert.equal(unsupportedCompanyResponse.statusCode, 400);
    assert.match(unsupportedCompanyResponse.payload.error, /한일후지코리아|후지글로벌로지스틱/);
    assert.equal(memory.tables.business_card_orders.length, 3);

    const otherUserCancelResponse = createResponse();
    await handler.handle(request('POST', `/api/business-card/orders/${thirdCreateResponse.payload.order.id}/cancel`, otherUserCookie), otherUserCancelResponse);
    assert.equal(otherUserCancelResponse.statusCode, 403);
    assert.equal(memory.tables.business_card_orders[2].status, 'pending_approval');

    const cancelResponse = createResponse();
    await handler.handle(request('POST', `/api/business-card/orders/${thirdCreateResponse.payload.order.id}/cancel`, userCookie), cancelResponse);
    assert.equal(cancelResponse.statusCode, 200);
    assert.equal(cancelResponse.payload.order.status, 'cancelled');
    assert.equal(cancelResponse.payload.order.cancelled_by, 'USER1');
    assert.ok(cancelResponse.payload.order.cancelled_at);

    const approveCancelledResponse = createResponse();
    await handler.handle(request('POST', `/api/business-card/orders/${thirdCreateResponse.payload.order.id}/approve`, adminCookie), approveCancelledResponse);
    assert.equal(approveCancelledResponse.statusCode, 409);

    const approveResponse = createResponse();
    await handler.handle(request('POST', `/api/business-card/orders/${createResponseValue.payload.order.id}/approve`, adminCookie), approveResponse);
    assert.equal(approveResponse.statusCode, 502);
    assert.equal(memory.tables.business_card_orders[0].status, 'send_failed');
    assert.match(memory.tables.business_card_orders[0].mail_error, /SMTP/);
    assert.equal(memory.tables.notifications.length, 1);
    assert.equal(memory.tables.notifications[0].type, 'BUSINESS_CARD_APPROVED');
    assert.equal(memory.tables.notifications[0].recipient_id, 'USER1');

    const rejectResponse = createResponse();
    await handler.handle(request('POST', `/api/business-card/orders/${secondCreateResponse.payload.order.id}/reject`, adminCookie, {
      reason: '전화번호를 확인해 주세요.',
    }), rejectResponse);
    assert.equal(rejectResponse.statusCode, 200);
    assert.equal(rejectResponse.payload.order.status, 'rejected');
    assert.equal(memory.tables.notifications.length, 2);
    assert.equal(memory.tables.notifications[1].type, 'BUSINESS_CARD_REJECTED');
    assert.match(memory.tables.notifications[1].message, /전화번호/);

    const userListResponse = createResponse();
    await handler.handle(request('GET', '/api/business-card/orders', userCookie), userListResponse);
    assert.equal(userListResponse.statusCode, 200);
    assert.equal(userListResponse.payload.orders.length, 3);
  } finally {
    const resolvedTemp = path.resolve(tempRoot);
    if (!resolvedTemp.startsWith(path.resolve(os.tmpdir()))) throw new Error('Unsafe temp cleanup target.');
    fs.rmSync(resolvedTemp, { recursive: true, force: true });
    if (previousProvider === undefined) delete process.env.DB_PROVIDER; else process.env.DB_PROVIDER = previousProvider;
    if (previousMailEnabled === undefined) delete process.env.BUSINESS_CARD_MAIL_ENABLED; else process.env.BUSINESS_CARD_MAIL_ENABLED = previousMailEnabled;
  }
});

test('applicants only see their own orders while admins see all orders', async () => {
  const context = createBusinessCardTestContext();
  try {
    const firstUserCookie = context.issueSession({ id: 'USER_A', name: '직원 A', role: 'USER' });
    const secondUserCookie = context.issueSession({ id: 'USER_B', name: '직원 B', role: 'USER' });
    const adminCookie = context.issueSession({ id: 'ADMIN_A', name: '관리자', role: 'ADMIN' });

    const firstOrderResponse = await context.createOrder(firstUserCookie, {
      cardData: { koreanName: '직원 A', email: 'a@example.invalid' },
    });
    const secondOrderResponse = await context.createOrder(secondUserCookie, {
      cardData: { koreanName: '직원 B', email: 'b@example.invalid' },
    });
    assert.equal(firstOrderResponse.statusCode, 201);
    assert.equal(secondOrderResponse.statusCode, 201);

    const firstList = await context.send('GET', '/api/business-card/orders', firstUserCookie);
    const secondList = await context.send('GET', '/api/business-card/orders', secondUserCookie);
    const adminList = await context.send('GET', '/api/business-card/orders', adminCookie);

    assert.deepEqual(firstList.payload.orders.map(order => order.requester_id), ['USER_A']);
    assert.deepEqual(secondList.payload.orders.map(order => order.requester_id), ['USER_B']);
    assert.deepEqual(new Set(adminList.payload.orders.map(order => order.requester_id)), new Set(['USER_A', 'USER_B']));
  } finally {
    context.cleanup();
  }
});

test('non-admin users are forbidden from settings and order action endpoints', async () => {
  const context = createBusinessCardTestContext();
  try {
    const userCookie = context.issueSession({ id: 'USER_A', name: '직원 A', role: 'USER' });
    const orderResponse = await context.createOrder(userCookie);
    assert.equal(orderResponse.statusCode, 201);
    const orderId = orderResponse.payload.order.id;

    const forbiddenResponses = await Promise.all([
      context.send('POST', '/api/business-card/settings', userCookie, {
        sendMode: 'automatic', recipientEmail: 'orders@example.invalid',
      }),
      context.send('POST', `/api/business-card/orders/${orderId}/approve`, userCookie),
      context.send('POST', `/api/business-card/orders/${orderId}/reject`, userCookie, { reason: '반려 사유' }),
      context.send('POST', `/api/business-card/orders/${orderId}/retry`, userCookie),
    ]);

    assert.deepEqual(forbiddenResponses.map(response => response.statusCode), [403, 403, 403, 403]);
    assert.equal(context.memory.tables.business_card_orders[0].status, 'pending_approval');
  } finally {
    context.cleanup();
  }
});

test('semi-automatic approval can retry a failed SMTP send successfully', async () => {
  const context = createBusinessCardTestContext({ mailEnabled: true });
  const originalCreateTransport = nodemailer.createTransport;
  const deliveries = [];
  nodemailer.createTransport = options => ({
    async sendMail(message) {
      deliveries.push({ options, message });
      if (deliveries.length === 1) throw new Error('Simulated SMTP connection failure');
      return { messageId: '<retry-success@example.invalid>' };
    },
  });

  try {
    const userCookie = context.issueSession({ id: 'USER_MAIL', name: '메일 테스트 직원', role: 'USER' });
    const adminCookie = context.issueSession({ id: 'ADMIN_MAIL', name: '메일 테스트 관리자', role: 'ADMIN' });
    const settingsResponse = await context.send('POST', '/api/business-card/settings', adminCookie, {
      sendMode: 'semi_automatic', recipientEmail: 'orders@example.invalid',
    });
    assert.equal(settingsResponse.statusCode, 200);
    assert.equal(settingsResponse.payload.sendMode, 'semi_automatic');

    const createResponse = await context.createOrder(userCookie, { quantity: 400 });
    assert.equal(createResponse.statusCode, 201);
    assert.equal(createResponse.payload.order.status, 'pending_approval');
    assert.equal(deliveries.length, 0);

    const failedApproval = await context.send(
      'POST', `/api/business-card/orders/${createResponse.payload.order.id}/approve`, adminCookie,
    );
    assert.equal(failedApproval.statusCode, 502);
    assert.equal(failedApproval.payload.order.status, 'send_failed');
    assert.match(failedApproval.payload.order.mail_error, /Simulated SMTP connection failure/);
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0].options.host, 'smtp.test.invalid');
    assert.equal(deliveries[0].message.to, 'orders@example.invalid');
    assert.equal(deliveries[0].message.attachments[0].contentType, 'image/jpeg');
    assert.ok(fs.existsSync(deliveries[0].message.attachments[0].path));

    const retryResponse = await context.send(
      'POST', `/api/business-card/orders/${createResponse.payload.order.id}/retry`, adminCookie,
    );
    assert.equal(retryResponse.statusCode, 200);
    assert.equal(retryResponse.payload.order.status, 'sent');
    assert.equal(retryResponse.payload.order.mail_message_id, '<retry-success@example.invalid>');
    assert.equal(deliveries.length, 2);
  } finally {
    nodemailer.createTransport = originalCreateTransport;
    context.cleanup();
  }
});

test('automatic mode sends the order immediately through the test transport', async () => {
  const context = createBusinessCardTestContext({ mailEnabled: true });
  const originalCreateTransport = nodemailer.createTransport;
  const deliveries = [];
  nodemailer.createTransport = options => ({
    async sendMail(message) {
      deliveries.push({ options, message });
      return { messageId: '<automatic-success@example.invalid>' };
    },
  });

  try {
    const userCookie = context.issueSession({ id: 'USER_AUTO', name: '자동 발송 직원', role: 'USER' });
    const adminCookie = context.issueSession({ id: 'ADMIN_AUTO', name: '자동 발송 관리자', role: 'ADMIN' });
    const settingsResponse = await context.send('POST', '/api/business-card/settings', adminCookie, {
      sendMode: 'automatic', recipientEmail: 'orders@example.invalid',
    });
    assert.equal(settingsResponse.statusCode, 200);
    assert.equal(settingsResponse.payload.sendMode, 'automatic');

    const createResponse = await context.createOrder(userCookie);
    assert.equal(createResponse.statusCode, 201);
    assert.equal(createResponse.payload.order.status, 'sent');
    assert.equal(createResponse.payload.order.approved_by, 'AUTO');
    assert.equal(createResponse.payload.order.mail_message_id, '<automatic-success@example.invalid>');
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0].message.to, 'orders@example.invalid');
    assert.equal(deliveries[0].message.attachments[0].contentType, 'image/jpeg');
  } finally {
    nodemailer.createTransport = originalCreateTransport;
    context.cleanup();
  }
});
