export interface FunctionEvent {
  httpMethod?: string | null;
}

export interface FunctionResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Content-Type': 'application/json',
};

export async function handler(event: FunctionEvent): Promise<FunctionResponse> {
  if (event.httpMethod === 'OPTIONS') {
    return {
      statusCode: 204,
      headers: CORS_HEADERS,
      body: '',
    };
  }

  return {
    statusCode: 410,
    headers: CORS_HEADERS,
    body: JSON.stringify({
      error: 'WITHDRAWAL_ENDPOINT_DEPRECATED',
      message: 'Use POST /api/wallet/withdraw on the authenticated Render API.',
    }),
  };
}