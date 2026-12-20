import React, { useRef, useState } from 'react';
import { AlertCircle, ArrowLeft, CheckCircle2, Eye, EyeOff, Loader2, Lock, ShieldCheck, X } from 'lucide-react';
import { apiRequest, setSessionToken } from '../lib/apiClient.ts';
import { lookupCnpjReceitaFederal } from '../lib/cnpjLookup.ts';
import { signInWithGoogle } from '../lib/firebase.ts';
import {
  formatCEP,
  formatCNPJ,
  formatPhoneBR,
  onlyDigits,
  validateCNPJ,
  validateEmail,
  validatePhoneBR,
} from '../lib/validators.ts';
import type { CustomerProfile } from '../types.ts';

interface AuthModalProps {
  initialMode?: 'login' | 'register' | 'forgot';
  privacyPolicyText: string;
  onClose: () => void;
  onAuthenticated: (customer?: CustomerProfile | null) => Promise<void>;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  initialMode = 'login',
  privacyPolicyText,
  onClose,
  onAuthenticated,
}) => {
  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>(initialMode);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [showPrivacyModal, setShowPrivacyModal] = useState(false);

  // Login state
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Register state
  const [cnpj, setCnpj] = useState('');
  const [legalName, setLegalName] = useState('');
  const [tradeName, setTradeName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [contactName, setContactName] = useState('');
  const [cep, setCep] = useState('');
  const [street, setStreet] = useState('');
  const [number, setNumber] = useState('');
  const [complement, setComplement] = useState('');
  const [neighborhood, setNeighborhood] = useState('');
  const [city, setCity] = useState('');
  const [stateUf, setStateUf] = useState('');
  const [lgpdAccepted, setLgpdAccepted] = useState(false);
  const [cnpjLookupState, setCnpjLookupState] = useState<'idle' | 'loading' | 'success' | 'warning' | 'error'>('idle');
  const [cnpjLookupMessage, setCnpjLookupMessage] = useState<string | null>(null);
  const lastLookedUpCnpjRef = useRef<string>('');
  const lookupSeqRef = useRef(0);

  const handleRegisterCnpjChange = async (rawValue: string) => {
    const formatted = formatCNPJ(rawValue);
    const digits = onlyDigits(formatted);
    setCnpj(formatted);

    if (digits.length < 14) {
      lookupSeqRef.current++;
      lastLookedUpCnpjRef.current = '';
      setCnpjLookupState('idle');
      setCnpjLookupMessage(null);
      return;
    }

    if (!validateCNPJ(digits)) {
      lookupSeqRef.current++;
      lastLookedUpCnpjRef.current = '';
      setCnpjLookupState('error');
      setCnpjLookupMessage('CNPJ inválido. Verifique os 14 dígitos informados.');
      return;
    }

    if (lastLookedUpCnpjRef.current === digits) {
      return;
    }

    lastLookedUpCnpjRef.current = digits;
    const seq = ++lookupSeqRef.current;
    setCnpjLookupState('loading');
    setCnpjLookupMessage('Consultando dados na Receita Federal...');
    setError(null);

    try {
      const data = await lookupCnpjReceitaFederal(digits);
      if (seq !== lookupSeqRef.current) return;

      setLegalName(data.legalName);
      setTradeName(data.tradeName || data.legalName);
      if (data.email) setEmail(data.email);
      if (data.phone) setPhone(data.phone);
      if (data.cep) setCep(data.cep);
      if (data.street) setStreet(data.street);
      if (data.number) setNumber(data.number);
      if (data.complement) setComplement(data.complement);
      if (data.neighborhood) setNeighborhood(data.neighborhood);
      if (data.city) setCity(data.city);
      if (data.state) setStateUf(data.state);

      if (data.isActive) {
        setCnpjLookupState('success');
        setCnpjLookupMessage(`Validado na Receita Federal — Situação: ${data.status}.`);
      } else {
        setCnpjLookupState('warning');
        setCnpjLookupMessage(`Atenção: situação cadastral na Receita Federal: ${data.status}.`);
      }
    } catch (err) {
      if (seq !== lookupSeqRef.current) return;
      setCnpjLookupState('error');
      setCnpjLookupMessage(
        err instanceof Error
          ? err.message
          : 'Não foi possível consultar a Receita Federal. Preencha os dados manualmente.'
      );
    }
  };

  // Forgot / Reset state
  const [forgotEmail, setForgotEmail] = useState('');
  const [resetStage, setResetStage] = useState<'request' | 'confirm'>('request');
  const [resetCode, setResetCode] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);
    if (!validateEmail(loginEmail) || !loginPassword) {
      setError('Informe um e-mail e senha válidos.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{ token: string; customer: CustomerProfile }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: loginEmail, password: loginPassword }),
      });
      setSessionToken(res.token);
      await onAuthenticated(res.customer);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao entrar.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setLoading(true);
    try {
      setSessionToken(null);
      await signInWithGoogle();
      await onAuthenticated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível autenticar com Google.');
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);

    if (!validateCNPJ(cnpj)) {
      setError('CNPJ inválido. Verifique os 14 dígitos.');
      return;
    }
    if (legalName.trim().length < 3) {
      setError('Informe a Razão Social completa.');
      return;
    }
    if (tradeName.trim().length < 2) {
      setError('Informe o Nome Fantasia.');
      return;
    }
    if (!validateEmail(email)) {
      setError('Formato de e-mail inválido.');
      return;
    }
    if (!validatePhoneBR(phone)) {
      setError('Informe um telefone/WhatsApp válido com DDD.');
      return;
    }
    if (password.length < 8) {
      setError('A senha deve ter pelo menos 8 caracteres.');
      return;
    }
    if (password !== confirmPassword) {
      setError('A confirmação de senha não confere.');
      return;
    }
    if (!lgpdAccepted) {
      setError('Aceite o termo de privacidade (LGPD) para concluir o cadastro.');
      return;
    }

    setLoading(true);
    try {
      const res = await apiRequest<{
        token: string;
        customer: CustomerProfile;
        message: string;
      }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          cnpj,
          legalName,
          tradeName,
          email,
          phone,
          password,
          confirmPassword,
          contactName,
          cep,
          street,
          number,
          complement,
          neighborhood,
          city,
          state: stateUf,
          lgpdAccepted,
        }),
      });
      setSessionToken(res.token);
      await onAuthenticated(res.customer);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao cadastrar cliente.');
    } finally {
      setLoading(false);
    }
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);
    setLoading(true);
    try {
      if (resetStage === 'request') {
        const res = await apiRequest<{ message: string }>('/api/auth/forgot-password', {
          method: 'POST',
          body: JSON.stringify({ email: forgotEmail }),
        });
        setInfoMsg(res.message);
        setResetStage('confirm');
      } else {
        const res = await apiRequest<{ message: string }>('/api/auth/reset-password', {
          method: 'POST',
          body: JSON.stringify({
            email: forgotEmail,
            code: resetCode,
            newPassword,
          }),
        });
        setInfoMsg(res.message);
        setMode('login');
        setLoginEmail(forgotEmail);
        setResetStage('request');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro na recuperação de senha.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#102A43]/65 backdrop-blur-xs sm:p-4 overflow-y-auto">
      <div className="w-full sm:max-w-xl bg-white rounded-t-3xl sm:rounded-2xl shadow-2xl border border-slate-200 max-h-[94vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 bg-[#102A43] text-white flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            {mode === 'forgot' && (
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
                aria-label="Voltar ao login"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-white/10 cursor-pointer"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
            )}
            <h2 className="text-lg font-bold truncate">
              {mode === 'login'
                ? 'Acesso do Cliente B2B'
                : mode === 'register'
                  ? 'Cadastro de Empresa (CNPJ)'
                  : 'Recuperar Senha'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar janela de acesso"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Mode Switcher */}
        {mode !== 'forgot' && (
          <div className="px-6 pt-4 pb-2 shrink-0">
            <div className="grid grid-cols-2 gap-1 p-1 bg-[#F4F6F8] rounded-xl">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
                className={`min-h-[40px] rounded-lg text-sm font-semibold transition-colors cursor-pointer ${
                  mode === 'login' ? 'bg-white text-[#102A43] shadow-xs' : 'text-slate-600 hover:text-[#102A43]'
                }`}
              >
                Já tenho cadastro
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setError(null);
                }}
                className={`min-h-[40px] rounded-lg text-sm font-semibold transition-colors cursor-pointer ${
                  mode === 'register' ? 'bg-white text-[#102A43] shadow-xs' : 'text-slate-600 hover:text-[#102A43]'
                }`}
              >
                Cadastrar CNPJ
              </button>
            </div>
          </div>
        )}

        {/* Body */}
        <div className="px-6 py-4 overflow-y-auto flex-1">
          {error && (
            <div className="mb-4 rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-800">
              {error}
            </div>
          )}
          {infoMsg && (
            <div className="mb-4 rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-sm text-emerald-800 flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{infoMsg}</span>
            </div>
          )}

          {mode === 'login' && (
            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label htmlFor="login-email" className="block text-sm font-medium text-[#102A43] mb-1.5">
                  E-mail comercial
                </label>
                <input
                  id="login-email"
                  type="email"
                  required
                  value={loginEmail}
                  onChange={(e) => setLoginEmail(e.target.value)}
                  placeholder="compras@suaempresa.com.br"
                  className="w-full min-h-[46px] rounded-xl border border-slate-300 px-3.5 text-sm text-[#102A43] focus:outline-none focus:border-[#102A43] focus:ring-2 focus:ring-[#102A43]/15"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="login-pass" className="text-sm font-medium text-[#102A43]">
                    Senha
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('forgot');
                      setForgotEmail(loginEmail);
                      setError(null);
                    }}
                    className="text-xs font-medium text-[#102A43] hover:text-[#D97706] underline underline-offset-2 cursor-pointer"
                  >
                    Esqueci minha senha
                  </button>
                </div>
                <div className="relative">
                  <input
                    id="login-pass"
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    placeholder="Sua senha de acesso"
                    className="w-full min-h-[46px] rounded-xl border border-slate-300 px-3.5 pr-11 text-sm text-[#102A43] focus:outline-none focus:border-[#102A43] focus:ring-2 focus:ring-[#102A43]/15"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label="Mostrar ou ocultar senha"
                    className="absolute right-2 top-1/2 -translate-y-1/2 min-h-[38px] min-w-[38px] flex items-center justify-center text-slate-500 hover:text-[#102A43] cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[48px] rounded-xl bg-[#F59E0B] text-[#102A43] font-bold text-sm hover:bg-[#D97706] disabled:opacity-50 transition-colors cursor-pointer"
              >
                {loading ? 'Entrando...' : 'Entrar na conta'}
              </button>

              <div className="relative py-2">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-slate-200" />
                </div>
                <div className="relative flex justify-center">
                  <span className="bg-white px-3 text-xs text-slate-500">ou acesse com conta corporativa Google</span>
                </div>
              </div>

              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={loading}
                className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white text-[#102A43] font-semibold text-sm hover:bg-[#F4F6F8] transition-colors flex items-center justify-center gap-2.5 cursor-pointer"
              >
                <Lock className="w-4 h-4 text-[#102A43]" />
                <span>Continuar com Google</span>
              </button>
            </form>
          )}

          {mode === 'register' && (
            <form onSubmit={handleRegister} className="space-y-5">
              <div>
                <h3 className="text-sm font-bold text-[#102A43] pb-2 border-b border-slate-200">
                  Dados obrigatórios da empresa
                </h3>
                <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-xs font-semibold text-[#334155] mb-1">CNPJ *</label>
                    <div className="relative">
                      <input
                        type="text"
                        inputMode="numeric"
                        required
                        value={cnpj}
                        onChange={(e) => void handleRegisterCnpjChange(e.target.value)}
                        placeholder="00.000.000/0001-00"
                        className={`w-full min-h-[44px] rounded-xl border px-3 pr-9 text-sm font-mono-num text-[#102A43] focus:outline-none ${
                          cnpjLookupState === 'error'
                            ? 'border-red-400 focus:border-red-500'
                            : cnpjLookupState === 'success'
                              ? 'border-emerald-500 focus:border-emerald-600'
                              : cnpjLookupState === 'warning'
                                ? 'border-amber-400 focus:border-amber-500'
                                : 'border-slate-300 focus:border-[#102A43]'
                        }`}
                      />
                      {cnpjLookupState === 'loading' && (
                        <Loader2 className="w-4 h-4 text-[#102A43] animate-spin absolute right-3 top-1/2 -translate-y-1/2" />
                      )}
                      {cnpjLookupState === 'success' && (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 absolute right-3 top-1/2 -translate-y-1/2" />
                      )}
                      {(cnpjLookupState === 'warning' || cnpjLookupState === 'error') && (
                        <AlertCircle
                          className={`w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 ${
                            cnpjLookupState === 'warning' ? 'text-amber-600' : 'text-red-500'
                          }`}
                        />
                      )}
                    </div>
                    {cnpjLookupMessage && (
                      <p
                        className={`mt-1 text-[11px] leading-snug ${
                          cnpjLookupState === 'success'
                            ? 'text-emerald-700'
                            : cnpjLookupState === 'warning'
                              ? 'text-amber-700'
                              : cnpjLookupState === 'error'
                                ? 'text-red-700'
                                : 'text-slate-500'
                        }`}
                      >
                        {cnpjLookupMessage}
                      </p>
                    )}
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#334155] mb-1">Telefone / WhatsApp *</label>
                    <input
                      type="tel"
                      required
                      value={phone}
                      onChange={(e) => setPhone(formatPhoneBR(e.target.value))}
                      placeholder="(11) 99999-9999"
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm font-mono-num text-[#102A43] focus:outline-none focus:border-[#102A43]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-[#334155] mb-1">Razão Social *</label>
                    <input
                      type="text"
                      required
                      value={legalName}
                      onChange={(e) => setLegalName(e.target.value)}
                      placeholder="Razão Social conforme Receita Federal"
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-[#102A43] focus:outline-none focus:border-[#102A43]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#334155] mb-1">Nome Fantasia *</label>
                    <input
                      type="text"
                      required
                      value={tradeName}
                      onChange={(e) => setTradeName(e.target.value)}
                      placeholder="Nome comercial"
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-[#102A43] focus:outline-none focus:border-[#102A43]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#334155] mb-1">E-mail corporativo *</label>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="compras@empresa.com.br"
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-[#102A43] focus:outline-none focus:border-[#102A43]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#334155] mb-1">Senha (mín. 8 dígitos) *</label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-[#102A43] focus:outline-none focus:border-[#102A43]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#334155] mb-1">Confirmar senha *</label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-[#102A43] focus:outline-none focus:border-[#102A43]"
                    />
                  </div>
                </div>
              </div>

              <div>
                <h3 className="text-sm font-bold text-[#102A43] pb-2 border-b border-slate-200">
                  Dados complementares e endereço de entrega
                </h3>
                <div className="mt-3 grid grid-cols-1 sm:grid-cols-6 gap-3">
                  <div className="sm:col-span-4">
                    <label className="block text-xs font-semibold text-[#334155] mb-1">Responsável pela compra</label>
                    <input
                      type="text"
                      value={contactName}
                      onChange={(e) => setContactName(e.target.value)}
                      placeholder="Nome do comprador"
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-[#102A43]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-[#334155] mb-1">CEP</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={cep}
                      onChange={(e) => setCep(formatCEP(e.target.value))}
                      placeholder="00000-000"
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm font-mono-num text-[#102A43]"
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <label className="block text-xs font-semibold text-[#334155] mb-1">Endereço</label>
                    <input
                      type="text"
                      value={street}
                      onChange={(e) => setStreet(e.target.value)}
                      placeholder="Rua, Avenida..."
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-[#102A43]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-[#334155] mb-1">Número</label>
                    <input
                      type="text"
                      value={number}
                      onChange={(e) => setNumber(e.target.value)}
                      placeholder="123"
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-[#102A43]"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block text-xs font-semibold text-[#334155] mb-1">Complemento</label>
                    <input
                      type="text"
                      value={complement}
                      onChange={(e) => setComplement(e.target.value)}
                      placeholder="Galpão, Sala..."
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-[#102A43]"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block text-xs font-semibold text-[#334155] mb-1">Bairro</label>
                    <input
                      type="text"
                      value={neighborhood}
                      onChange={(e) => setNeighborhood(e.target.value)}
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-[#102A43]"
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <label className="block text-xs font-semibold text-[#334155] mb-1">Cidade</label>
                    <input
                      type="text"
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-[#102A43]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-[#334155] mb-1">UF</label>
                    <input
                      type="text"
                      maxLength={2}
                      value={stateUf}
                      onChange={(e) => setStateUf(e.target.value.toUpperCase())}
                      placeholder="SP"
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm uppercase text-[#102A43]"
                    />
                  </div>
                </div>
              </div>

              {/* LGPD Consent */}
              <div className="rounded-xl bg-[#F4F6F8] p-4 space-y-2">
                <label className="flex items-start gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={lgpdAccepted}
                    onChange={(e) => setLgpdAccepted(e.target.checked)}
                    className="mt-1 w-4 h-4 rounded border-slate-400 accent-[#102A43]"
                  />
                  <span className="text-xs text-[#334155] leading-relaxed">
                    Autorizo o tratamento dos dados cadastrais empresariais para consulta/integração ao ERP VHSYS e emissão de pedidos comerciais, conforme a{' '}
                    <button
                      type="button"
                      onClick={() => setShowPrivacyModal(!showPrivacyModal)}
                      className="font-semibold text-[#102A43] underline underline-offset-2 cursor-pointer"
                    >
                      Política de Privacidade (LGPD)
                    </button>
                    .
                  </span>
                </label>
                {showPrivacyModal && (
                  <div className="mt-2 pt-2 border-t border-slate-200 text-xs text-slate-600 leading-relaxed flex items-start gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#102A43] shrink-0 mt-0.5" />
                    <p>{privacyPolicyText}</p>
                  </div>
                )}
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[48px] rounded-xl bg-[#F59E0B] text-[#102A43] font-bold text-sm hover:bg-[#D97706] disabled:opacity-50 transition-colors cursor-pointer"
              >
                {loading ? 'Validando CNPJ e sincronizando...' : 'Concluir cadastro empresarial'}
              </button>
            </form>
          )}

          {mode === 'forgot' && (
            <form onSubmit={handleForgotSubmit} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-[#102A43] mb-1.5">E-mail cadastrado</label>
                <input
                  type="email"
                  required
                  value={forgotEmail}
                  onChange={(e) => setForgotEmail(e.target.value)}
                  placeholder="compras@empresa.com.br"
                  className="w-full min-h-[46px] rounded-xl border border-slate-300 px-3.5 text-sm text-[#102A43]"
                />
              </div>

              {resetStage === 'confirm' && (
                <>
                  <div>
                    <label className="block text-sm font-medium text-[#102A43] mb-1.5">Código de recuperação (6 dígitos)</label>
                    <input
                      type="text"
                      required
                      value={resetCode}
                      onChange={(e) => setResetCode(e.target.value)}
                      placeholder="000000"
                      className="w-full min-h-[46px] rounded-xl border border-slate-300 px-3.5 text-sm font-mono-num text-[#102A43]"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-[#102A43] mb-1.5">Nova senha (mín. 8 dígitos)</label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className="w-full min-h-[46px] rounded-xl border border-slate-300 px-3.5 text-sm text-[#102A43]"
                    />
                  </div>
                </>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[48px] rounded-xl bg-[#102A43] text-white font-bold text-sm hover:bg-[#1a3a5c] disabled:opacity-50 cursor-pointer"
              >
                {loading
                  ? 'Processando...'
                  : resetStage === 'request'
                    ? 'Solicitar código de recuperação'
                    : 'Redefinir senha'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
