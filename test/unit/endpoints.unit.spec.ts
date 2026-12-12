import type { Response } from 'node-fetch';
import {
  FetchLike,
  LoginResultResponse,
  ParamType,
  SolixApi,
  getConnectionInfo,
  getSolarbankConnectionState,
} from '../../src/api';
import onlineLowBattery from '../fixtures/scene_info_online_low_battery.json';
import onlinePvCharging from '../fixtures/scene_info_online_pv_charging.json';

const mockFetch = jest.fn() as jest.MockedFunction<FetchLike>;

function mockResponse(status: number, body: unknown): Response {
  return {
    status,
    json: jest.fn().mockResolvedValue(body),
    text: jest.fn().mockResolvedValue(JSON.stringify(body)),
  } as unknown as Response;
}

const OK = { code: 0, msg: 'success!', trace_id: 't' };
const BASE_URL = 'https://ankerpower-api-eu.anker.com';

const LOGIN = {
  user_id: 'user123',
  auth_token: 'tok-abc',
  token_expires_at: 9999999999,
} as LoginResultResponse;

function makeApi(country = 'de') {
  return new SolixApi({
    username: 'test@example.com',
    password: 'secret',
    country,
    logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
    fetch: mockFetch,
  });
}

function lastCall() {
  const [url, init] = mockFetch.mock.calls[mockFetch.mock.calls.length - 1];
  return {
    url,
    init,
    body: init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : undefined,
    headers: init?.headers as Record<string, string>,
  };
}

describe('authenticated endpoints — request shaping', () => {
  let api: ReturnType<SolixApi['withLogin']>;

  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValue(mockResponse(200, { ...OK, data: {} }));
    api = makeApi().withLogin(LOGIN);
  });

  it.each([
    ['getRelateAndBindDevices', '/power_service/v1/app/get_relate_and_bind_devices', () => api.getRelateAndBindDevices(), {}],
    ['siteHomepage', '/power_service/v1/site/get_site_homepage', () => api.siteHomepage(), {}],
    ['getSiteList', '/power_service/v1/site/get_site_list', () => api.getSiteList(), {}],
    ['scenInfo', '/power_service/v1/site/get_scen_info', () => api.scenInfo('site1'), { site_id: 'site1' }],
    [
      'getHomeLoadChart (default device)',
      '/power_service/v1/site/get_home_load_chart',
      () => api.getHomeLoadChart({ siteId: 'site1' }),
      { site_id: 'site1', device_sn: '' },
    ],
    [
      'getHomeLoadChart (device)',
      '/power_service/v1/site/get_home_load_chart',
      () => api.getHomeLoadChart({ siteId: 'site1', deviceSn: 'SN1' }),
      { site_id: 'site1', device_sn: 'SN1' },
    ],
  ])('%s POSTs %s with the expected body', async (_name, path, call, body) => {
    await call();
    const sent = lastCall();
    expect(sent.url).toBe(`${BASE_URL}${path}`);
    expect(sent.init?.method).toBe('POST');
    expect(sent.body).toEqual(body);
  });

  it('getUserMqttInfo POSTs without a body', async () => {
    await api.getUserMqttInfo();
    const sent = lastCall();
    expect(sent.url).toBe(`${BASE_URL}/app/devicemanage/get_user_mqtt_info`);
    expect(sent.init?.body).toBeUndefined();
  });

  it('sends the standard app headers and auth headers on every call', async () => {
    await api.scenInfo('site1');
    const { headers } = lastCall();
    expect(headers).toMatchObject({
      'Content-Type': 'application/json',
      Country: 'DE',
      'App-Name': 'anker_power',
      'Os-Type': 'android',
      'X-Auth-Token': 'tok-abc',
    });
    expect(headers.Timezone).toMatch(/^GMT[+-]\d{2}:\d{2}$/);
  });

  it('returns the parsed response body unchanged', async () => {
    mockFetch.mockResolvedValue(mockResponse(200, { ...OK, data: { site_list: [{ site_id: 's' }] } }));
    await expect(api.getSiteList()).resolves.toEqual({
      ...OK,
      data: { site_list: [{ site_id: 's' }] },
    });
  });

  it('rejects when the body is not JSON (e.g. an HTML 5xx page)', async () => {
    const res = mockResponse(502, 'Bad Gateway');
    (res.json as jest.Mock).mockRejectedValue(new SyntaxError('Unexpected token <'));
    mockFetch.mockResolvedValue(res);
    await expect(api.scenInfo('site1')).rejects.toThrow(SyntaxError);
  });

  it('rejects when the network call fails', async () => {
    mockFetch.mockRejectedValue(new Error('ECONNRESET'));
    await expect(api.scenInfo('site1')).rejects.toThrow('ECONNRESET');
  });

  it('passes API-level errors through without throwing (code != 0)', async () => {
    mockFetch.mockResolvedValue(mockResponse(200, { code: 10003, msg: 'token expired', data: null }));
    const res = await api.scenInfo('site1');
    expect(res.code).toBe(10003);
    expect(res.data).toBeNull();
  });
});

describe('energyAnalysis — request body', () => {
  let api: ReturnType<SolixApi['withLogin']>;
  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValue(mockResponse(200, { ...OK, data: {} }));
    api = makeApi().withLogin(LOGIN);
  });

  it('defaults device_type to solar_production and leaves end_time empty', async () => {
    await api.energyAnalysis({ siteId: 's', deviceSn: 'd', type: 'week', startTime: new Date('2026-12-09T10:00:00Z') });
    expect(lastCall().body).toEqual({
      site_id: 's',
      device_sn: 'd',
      type: 'week',
      start_time: '2026-12-09',
      device_type: 'solar_production',
      end_time: '',
    });
  });

  it('formats end_time like start_time, zero padded, month 1-based', async () => {
    await api.energyAnalysis({
      siteId: 's',
      deviceSn: 'd',
      type: 'year',
      deviceType: 'solarbank',
      startTime: new Date('2026-01-01T00:00:00Z'),
      endTime: new Date('2026-02-03T00:00:00Z'),
    });
    expect(lastCall().body).toMatchObject({
      start_time: '2026-01-01',
      end_time: '2026-02-03',
      device_type: 'solarbank',
    });
  });

  it('formats December as 12', async () => {
    await api.energyAnalysis({ siteId: 's', deviceSn: 'd', type: 'day', startTime: new Date('2026-12-31T00:00:00Z') });
    expect(lastCall().body).toMatchObject({ start_time: '2026-12-31' });
  });
});

describe('site device params', () => {
  let api: ReturnType<SolixApi['withLogin']>;
  beforeEach(() => {
    mockFetch.mockReset();
    api = makeApi().withLogin(LOGIN);
  });

  it('getSiteDeviceParam sends site_id and param_type', async () => {
    mockFetch.mockResolvedValue(mockResponse(200, { ...OK, data: { param_data: '{}' } }));
    await api.getSiteDeviceParam({ paramType: ParamType.LoadConfiguration, siteId: 's' });
    expect(lastCall().url).toBe(`${BASE_URL}/power_service/v1/site/get_site_device_param`);
    expect(lastCall().body).toEqual({ site_id: 's', param_type: ParamType.LoadConfiguration });
  });

  it('getSiteDeviceParam passes a null data field through', async () => {
    mockFetch.mockResolvedValue(mockResponse(200, { ...OK, data: null }));
    const res = await api.getSiteDeviceParam({ paramType: ParamType.LoadConfiguration, siteId: 's' });
    expect(res.data).toBeNull();
  });

  it('getSiteDeviceParam rejects invalid JSON in param_data', async () => {
    mockFetch.mockResolvedValue(mockResponse(200, { ...OK, data: { param_data: 'not json' } }));
    await expect(
      api.getSiteDeviceParam({ paramType: ParamType.LoadConfiguration, siteId: 's' }),
    ).rejects.toThrow(SyntaxError);
  });

  it('setSiteDeviceParam defaults cmd to 17', async () => {
    mockFetch.mockResolvedValue(mockResponse(200, { ...OK, data: {} }));
    await api.setSiteDeviceParam({
      paramType: ParamType.LoadConfiguration,
      siteId: 's',
      paramData: { ranges: [] } as never,
    });
    expect(lastCall().url).toBe(`${BASE_URL}/power_service/v1/site/set_site_device_param`);
    expect(lastCall().body).toMatchObject({ site_id: 's', cmd: 17 });
  });

  it('setSiteDeviceParam honours an explicit cmd', async () => {
    mockFetch.mockResolvedValue(mockResponse(200, { ...OK, data: {} }));
    await api.setSiteDeviceParam({
      paramType: ParamType.LoadConfiguration,
      siteId: 's',
      cmd: 5,
      paramData: { ranges: [] } as never,
    });
    expect(lastCall().body).toMatchObject({ cmd: 5 });
  });
});

describe('login() — edge cases', () => {
  beforeEach(() => mockFetch.mockReset());

  it('passes a rate-limited response (data: null) through instead of throwing', async () => {
    mockFetch.mockResolvedValue(mockResponse(200, { code: 0, msg: 'x', data: null }));
    const res = await makeApi().login();
    expect(res.data).toBeNull();
  });

  it('always talks to the EU server, whatever the country (documents current behaviour)', async () => {
    mockFetch.mockResolvedValue(mockResponse(200, { ...OK, data: LOGIN }));
    await makeApi('us').login();
    expect(lastCall().url).toBe(`${BASE_URL}/passport/login`);
    expect(lastCall().headers.Country).toBe('US');
  });

  it('sends country, email and the public key in the login body', async () => {
    mockFetch.mockResolvedValue(mockResponse(200, { ...OK, data: LOGIN }));
    await makeApi('de').login();
    const { body } = lastCall();
    expect(body).toMatchObject({ ab: 'DE', email: 'test@example.com', enc: 0 });
    expect((body?.client_secret_info as { public_key: string }).public_key).toMatch(/^04[0-9a-f]{128}$/);
  });

  it('uses a fresh key pair per instance (different encrypted password)', async () => {
    mockFetch.mockResolvedValue(mockResponse(200, { ...OK, data: LOGIN }));
    await makeApi().login();
    const first = lastCall().body?.password;
    await makeApi().login();
    expect(lastCall().body?.password).not.toBe(first);
  });
});

describe('connection state — real-device scenarios', () => {
  it('reports online with PV power and a charging battery', () => {
    const info = getConnectionInfo(onlinePvCharging.data);
    expect(info.state).toBe('online');
    expect(info.devices).toEqual([{ device_sn: 'APCGQ80E21300073', state: 'online' }]);
    expect(onlinePvCharging.data.solarbank_info.total_photovoltaic_power).toBe('257');
  });

  it('keeps a low-battery device without PV online (drained, not offline)', () => {
    const info = getConnectionInfo(onlineLowBattery.data);
    expect(info.state).toBe('online');
    expect(onlineLowBattery.data.solarbank_info.solarbank_list[0].battery_power).toBe('7');
  });

  it('handles a Solarbank 2 E1600 Pro payload (empty main_version, output_power as string)', () => {
    const sb = onlinePvCharging.data.solarbank_info.solarbank_list[0];
    expect(sb.main_version).toBe('');
    expect(sb.device_pn).toBe('A17C1');
  });
});

describe('getSolarbankConnectionState() — edge cases', () => {
  it('is online for status "1" with is_display true', () => {
    expect(getSolarbankConnectionState({ status: '1', is_display: true })).toBe('online');
  });
  it('is offline for status "1" when is_display is false', () => {
    expect(getSolarbankConnectionState({ status: '1', is_display: false })).toBe('offline');
  });
  it('is offline for status "0" regardless of is_display', () => {
    expect(getSolarbankConnectionState({ status: '0', is_display: true })).toBe('offline');
  });
  it('treats an unknown status as online unless it is "0"', () => {
    expect(getSolarbankConnectionState({ status: '2', is_display: true })).toBe('online');
  });
  it('tolerates a missing solarbank_info', () => {
    expect(getConnectionInfo({} as never)).toEqual({ state: 'offline', devices: [] });
  });
});
