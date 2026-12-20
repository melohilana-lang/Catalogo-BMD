import { apiRequest } from './apiClient.ts';
import { onlyDigits } from './validators.ts';

export interface CnpjLookupResult {
  cnpj: string;
  legalName: string;
  tradeName: string;
  email: string;
  phone: string;
  status: string;
  isActive: boolean;
  cep: string;
  street: string;
  number: string;
  complement: string;
  neighborhood: string;
  city: string;
  state: string;
  source: string;
}

export async function lookupCnpjReceitaFederal(rawCnpj: string): Promise<CnpjLookupResult> {
  const digits = onlyDigits(rawCnpj);
  return apiRequest<CnpjLookupResult>(`/api/cnpj/${encodeURIComponent(digits)}`);
}
