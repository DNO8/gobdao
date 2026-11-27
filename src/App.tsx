import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnchorProvider, BN, Idl, Program, web3 } from '@coral-xyz/anchor';
import {
  ConnectionProvider,
  WalletProvider,
  useAnchorWallet,
  useConnection,
  useWallet,
} from '@solana/wallet-adapter-react';
import { WalletModalProvider, useWalletModal } from '@solana/wallet-adapter-react-ui';
import { PhantomWalletAdapter } from '@solana/wallet-adapter-phantom';
import { PublicKey, SystemProgram, clusterApiUrl } from '@solana/web3.js';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  LogOut,
  RefreshCw,
  Search,
  ShieldCheck,
  UserCheck,
  Users,
} from 'lucide-react';

// ---------------------------------------------------------------------------
// Configuración del programa desplegado en Solana Devnet
// ---------------------------------------------------------------------------

const PROGRAM_ID = new PublicKey('3CzP43JJapeqoHJrHdYcvhRAYGNPrxu4QLuTcgSt3ExL');
const DEVNET_ENDPOINT = clusterApiUrl('devnet');

const CHILEDAO_IDL: Idl = {
  version: '0.1.0',
  name: 'chiledao_gob',
  instructions: [
    {
      name: 'initialize',
      accounts: [
        { name: 'config', isMut: true, isSigner: false },
        { name: 'admin', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
      ],
      args: [],
    },
    {
      name: 'recordAttendance',
      accounts: [
        { name: 'config', isMut: false, isSigner: false },
        { name: 'attendance', isMut: true, isSigner: false },
        { name: 'admin', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
      ],
      args: [{ name: 'wallet', type: 'publicKey' }],
    },
  ],
  accounts: [
    {
      name: 'Config',
      type: {
        kind: 'struct',
        fields: [{ name: 'admin', type: 'publicKey' }],
      },
    },
    {
      name: 'Attendance',
      type: {
        kind: 'struct',
        fields: [
          { name: 'wallet', type: 'publicKey' },
          { name: 'count', type: 'u64' },
        ],
      },
    },
  ],
  errors: [
    { code: 6000, name: 'Unauthorized', msg: 'Solo el administrador puede marcar asistencia.' },
    { code: 6001, name: 'InvalidWallet', msg: 'La cuenta indicada no es válida.' },
    { code: 6002, name: 'Overflow', msg: 'El contador de asistencias se desbordó.' },
  ],
};

// Constantes BN para operar valores u64 de Anchor de forma segura
const ZERO_BN = new BN(0);
const ONE_BN = new BN(1);
const THOUSAND_BN = new BN(1000);

interface AttendanceEntry {
  accountPda: PublicKey;
  wallet: PublicKey;
  count: BN;
  votingPower: BN;
}

interface RecentMark {
  wallet: string;
  countAfter: BN | null;
  recordedAt: string;
}

// ---------------------------------------------------------------------------
// Utilidades de formato y PDAs (sin jerga técnica en textos de usuario)
// ---------------------------------------------------------------------------

function shortenAddress(address: string, chars = 4): string {
  if (address.length <= chars * 2 + 3) return address;
  return `${address.slice(0, chars)}...${address.slice(-chars)}`;
}

function formatBn(value: BN): string {
  try {
    return Number(value.toString()).toLocaleString('es-CL');
  } catch {
    return value.toString();
  }
}

function computeSharePercent(count: BN, total: BN): string {
  if (total.lte(ZERO_BN) || count.lte(ZERO_BN)) return '0,0%';
  const tenths = count.mul(THOUSAND_BN).div(total).toNumber();
  const percent = tenths / 10;
  return `${percent.toLocaleString('es-CL', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
}

function deriveConfigPda(): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync([Buffer.from('config')], PROGRAM_ID);
  return pda;
}

function deriveAttendancePda(wallet: PublicKey): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync(
    [Buffer.from('attendance'), wallet.toBuffer()],
    PROGRAM_ID
  );
  return pda;
}

function mapProgramError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('6000') || raw.includes('Unauthorized') || raw.includes('0x1770')) {
    return 'Solo la cuenta administradora puede marcar asistencia.';
  }
  if (raw.includes('6001') || raw.includes('InvalidWallet') || raw.includes('0x1771')) {
    return 'La cuenta indicada no es válida.';
  }
  if (raw.includes('6002') || raw.includes('Overflow') || raw.includes('0x1772')) {
    return 'El contador de asistencias alcanzó su límite.';
  }
  if (raw.toLowerCase().includes('user rejected') || raw.toLowerCase().includes('rejected')) {
    return 'La acción fue cancelada antes de confirmarse.';
  }
  if (raw.toLowerCase().includes('already in use') || raw.toLowerCase().includes('0x0')) {
    return 'El registro público ya se encontraba inicializado.';
  }
  if (raw.toLowerCase().includes('attempt to debit') || raw.toLowerCase().includes('insufficient')) {
    return 'La cuenta administradora no tiene saldo suficiente para cubrir el registro.';
  }
  return 'No se pudo completar la operación. Verifica tu conexión e inténtalo nuevamente.';
}

// ---------------------------------------------------------------------------
// Componente principal de la interfaz ChileDAO-Gob
// ---------------------------------------------------------------------------

function ChileDaoGobApp() {
  const { connection } = useConnection();
  const { publicKey, connected, disconnect } = useWallet();
  const anchorWallet = useAnchorWallet();
  const { setVisible: setWalletModalVisible } = useWalletModal();

  const [configAdmin, setConfigAdmin] = useState<PublicKey | null>(null);
  const [configExists, setConfigExists] = useState<boolean | null>(null);
  const [records, setRecords] = useState<AttendanceEntry[]>([]);
  const [loadingRegistry, setLoadingRegistry] = useState<boolean>(true);
  const [registryError, setRegistryError] = useState<string | null>(null);

  // Estado del Panel del admin
  const [attendeeInput, setAttendeeInput] = useState<string>('');
  const [submittingMark, setSubmittingMark] = useState<boolean>(false);
  const [initializingConfig, setInitializingConfig] = useState<boolean>(false);
  const [adminFeedback, setAdminFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [recentMarks, setRecentMarks] = useState<RecentMark[]>([]);

  // Estado del Ranking público y utilidades UI
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [accountMenuOpen, setAccountMenuOpen] = useState<boolean>(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  // Cerrar menú de cuenta al hacer clic fuera
  useEffect(() => {
    function handleOutsideClick(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setAccountMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  // Instancia de programa Anchor (lectura pública incluso sin cuenta conectada)
  const readOnlyProgram = useMemo(() => {
    const dummyWallet = {
      publicKey: PublicKey.default,
      signTransaction: async <T extends web3.Transaction | web3.VersionedTransaction>(tx: T) => tx,
      signAllTransactions: async <T extends web3.Transaction | web3.VersionedTransaction>(txs: T[]) =>
        txs,
    };
    const provider = new AnchorProvider(connection, dummyWallet, { commitment: 'confirmed' });
    return new Program(CHILEDAO_IDL, PROGRAM_ID, provider);
  }, [connection]);

  const writableProgram = useMemo(() => {
    if (!anchorWallet) return null;
    const provider = new AnchorProvider(connection, anchorWallet, { commitment: 'confirmed' });
    return new Program(CHILEDAO_IDL, PROGRAM_ID, provider);
  }, [connection, anchorWallet]);

  // Carga del estado público desde la red
  const loadRegistry = useCallback(async () => {
    setLoadingRegistry(true);
    setRegistryError(null);
    try {
      const configPda = deriveConfigPda();
      const [configAccount, attendanceAccounts] = await Promise.all([
        readOnlyProgram.account.config.fetchNullable(configPda),
        readOnlyProgram.account.attendance.all(),
      ]);

      if (configAccount && (configAccount as { admin?: PublicKey }).admin) {
        setConfigAdmin((configAccount as { admin: PublicKey }).admin);
        setConfigExists(true);
      } else {
        setConfigAdmin(null);
        setConfigExists(false);
      }

      const parsed: AttendanceEntry[] = attendanceAccounts.map((item) => {
        const accountData = item.account as { wallet: PublicKey; count: BN | number | string };
        const countBn = BN.isBN(accountData.count)
          ? accountData.count
          : new BN(accountData.count.toString());
        return {
          accountPda: item.publicKey,
          wallet: accountData.wallet,
          count: countBn,
          votingPower: countBn.mul(ONE_BN),
        };
      });

      parsed.sort(
        (a, b) =>
          b.count.cmp(a.count) || a.wallet.toBase58().localeCompare(b.wallet.toBase58())
      );

      setRecords(parsed);
    } catch {
      setRegistryError('No se pudo cargar el registro público en este momento.');
    } finally {
      setLoadingRegistry(false);
    }
  }, [readOnlyProgram]);

  useEffect(() => {
    void loadRegistry();
  }, [loadRegistry]);

  // Cálculos derivados con BN
  const totalAttendance = useMemo(
    () => records.reduce((acc, item) => acc.add(item.count), ZERO_BN),
    [records]
  );

  const isAdmin = useMemo(
    () => Boolean(connected && publicKey && configAdmin && publicKey.equals(configAdmin)),
    [connected, publicKey, configAdmin]
  );

  const userRankIndex = useMemo(() => {
    if (!publicKey) return -1;
    return records.findIndex((entry) => entry.wallet.equals(publicKey));
  }, [records, publicKey]);

  const userEntry = useMemo(() => {
    if (userRankIndex === -1) return null;
    return records[userRankIndex];
  }, [records, userRankIndex]);

  const filteredRecords = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return records;
    return records.filter((entry) => entry.wallet.toBase58().toLowerCase().includes(query));
  }, [records, searchQuery]);

  // Copiar dirección de cuenta
  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(text);
      setTimeout(() => {
        setCopiedKey((current) => (current === text ? null : current));
      }, 1800);
    } catch {
      // Silencioso si el navegador bloquea el portapapeles
    }
  };

  // Inicialización única del Config (solo si aún no existe)
  const handleInitialize = async () => {
    if (!writableProgram || !anchorWallet) return;
    setInitializingConfig(true);
    setAdminFeedback(null);
    try {
      const configPda = deriveConfigPda();
      await writableProgram.methods
        .initialize()
        .accounts({
          config: configPda,
          admin: anchorWallet.publicKey,
          systemProgram: SystemProgram.programId,
        })
        .rpc();

      await loadRegistry();
      setAdminFeedback({
        type: 'success',
        message: 'Registro público inicializado. Tu cuenta quedó asignada como administradora.',
      });
    } catch (err) {
      setAdminFeedback({
        type: 'error',
        message: mapProgramError(err),
      });
    } finally {
      setInitializingConfig(false);
    }
  };

  // Acción principal: Marcar asistencia (recordAttendance)
  const handleRecordAttendance = async (event: React.FormEvent) => {
    event.preventDefault();
    setAdminFeedback(null);

    if (!writableProgram || !anchorWallet) {
      setAdminFeedback({
        type: 'error',
        message: 'Conecta la cuenta administradora para marcar asistencia.',
      });
      return;
    }

    const trimmed = attendeeInput.trim();
    if (!trimmed) {
      setAdminFeedback({
        type: 'error',
        message: 'Ingresa la dirección de cuenta del participante.',
      });
      return;
    }

    let attendeePubkey: PublicKey;
    try {
      attendeePubkey = new PublicKey(trimmed);
    } catch {
      setAdminFeedback({
        type: 'error',
        message: 'La dirección de cuenta ingresada no tiene un formato válido.',
      });
      return;
    }

    if (attendeePubkey.equals(PublicKey.default)) {
      setAdminFeedback({
        type: 'error',
        message: 'La cuenta indicada no es válida.',
      });
      return;
    }

    setSubmittingMark(true);
    try {
      const configPda = deriveConfigPda();
      const attendancePda = deriveAttendancePda(attendeePubkey);

      // Consultar contador previo en BN para estimar el nuevo valor tras confirmar
      const existing = await writableProgram.account.attendance.fetchNullable(attendancePda);
      const previousCount =
        existing && (existing as { count?: BN | number | string }).count !== undefined
          ? new BN((existing as { count: BN | number | string }).count.toString())
          : ZERO_BN;
      const expectedNextCount = previousCount.add(ONE_BN);

      await writableProgram.methods
        .recordAttendance(attendeePubkey)
        .accounts({
          config: configPda,
          attendance: attendancePda,
          admin: anchorWallet.publicKey,
          systemProgram: SystemProgram.programId,
        })
        .rpc();

      const now = new Date();
      const timeLabel = now.toLocaleTimeString('es-CL', {
        hour: '2-digit',
        minute: '2-digit',
      });

      setRecentMarks((prev) => [
        {
          wallet: attendeePubkey.toBase58(),
          countAfter: expectedNextCount,
          recordedAt: timeLabel,
        },
        ...prev.slice(0, 9),
      ]);

      setAttendeeInput('');
      setAdminFeedback({
        type: 'success',
        message: `Asistencia marcada para ${shortenAddress(attendeePubkey.toBase58(), 6)}. Ahora suma ${formatBn(expectedNextCount)} ${expectedNextCount.eq(ONE_BN) ? 'asistencia' : 'asistencias'}.`,
      });

      await loadRegistry();
    } catch (err) {
      setAdminFeedback({
        type: 'error',
        message: mapProgramError(err),
      });
    } finally {
      setSubmittingMark(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] text-[#0F172A]">
      {/* Barra superior institucional (3 zonas estrictas, 1 línea) */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-sm border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-6 sm:px-8 h-16 flex items-center justify-between gap-8">
          {/* Zona 1: Marca */}
          <a
            href="#inicio"
            className="font-display text-lg font-bold tracking-tight text-[#1E3A5F] whitespace-nowrap shrink-0"
          >
            ChileDAO-Gob
          </a>

          {/* Zona 2: Enlaces de navegación */}
          <nav
            aria-label="Navegación principal"
            className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600"
          >
            <a
              href="#inicio"
              className="hover:text-[#1E3A5F] transition-colors whitespace-nowrap shrink-0"
            >
              Inicio
            </a>
            <a
              href="#como-funciona"
              className="hover:text-[#1E3A5F] transition-colors whitespace-nowrap shrink-0"
            >
              ¿Cómo funciona?
            </a>
            {isAdmin && (
              <a
                href="#panel-admin"
                className="hover:text-[#1E3A5F] transition-colors whitespace-nowrap shrink-0"
              >
                Panel del admin
              </a>
            )}
            <a
              href="#mi-participacion"
              className="hover:text-[#1E3A5F] transition-colors whitespace-nowrap shrink-0"
            >
              Mi participación
            </a>
            <a
              href="#ranking-publico"
              className="hover:text-[#1E3A5F] transition-colors whitespace-nowrap shrink-0"
            >
              Ranking público
            </a>
          </nav>

          {/* Zona 3: Acción primaria única */}
          <div className="relative shrink-0" ref={menuRef}>
            {!connected || !publicKey ? (
              <button
                type="button"
                onClick={() => setWalletModalVisible(true)}
                className="px-4 py-2 text-sm font-semibold text-white bg-[#1E3A5F] hover:bg-[#162D4A] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E3A5F]"
              >
                Conectar cuenta
              </button>
            ) : (
              <div>
                <button
                  type="button"
                  onClick={() => setAccountMenuOpen((open) => !open)}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-[#1E3A5F] bg-[#EEF3F8] hover:bg-[#E2EAF3] border border-[#CBD5E1] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E3A5F]"
                >
                  <span className="font-mono text-xs sm:text-sm">
                    {shortenAddress(publicKey.toBase58())}
                  </span>
                  <ChevronDown className="w-4 h-4 text-[#1E3A5F]" aria-hidden="true" />
                </button>

                {accountMenuOpen && (
                  <div className="absolute right-0 mt-2 w-56 bg-white border border-slate-200 rounded-xl shadow-lg py-1.5 z-40">
                    <div className="px-4 py-2 border-b border-slate-100">
                      <p className="text-xs text-slate-500">
                        {isAdmin ? 'Cuenta administradora' : 'Cuenta conectada'}
                      </p>
                      <p className="font-mono text-xs text-slate-800 truncate mt-0.5">
                        {publicKey.toBase58()}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        void handleCopy(publicKey.toBase58());
                        setAccountMenuOpen(false);
                      }}
                      className="w-full px-4 py-2.5 text-left text-sm text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                    >
                      <Copy className="w-4 h-4 text-slate-500" aria-hidden="true" />
                      <span>Copiar dirección</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        setWalletModalVisible(true);
                      }}
                      className="w-full px-4 py-2.5 text-left text-sm text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                    >
                      <Users className="w-4 h-4 text-slate-500" aria-hidden="true" />
                      <span>Cambiar cuenta</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        void disconnect();
                      }}
                      className="w-full px-4 py-2.5 text-left text-sm text-red-700 hover:bg-red-50 flex items-center gap-2.5 cursor-pointer"
                    >
                      <LogOut className="w-4 h-4 text-red-600" aria-hidden="true" />
                      <span>Desconectar</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* ----------------------------------------------------------------- */}
        {/* PANTALLA 1: INICIO Y ¿CÓMO FUNCIONA?                             */}
        {/* ----------------------------------------------------------------- */}
        <section id="inicio" className="bg-white border-b border-slate-200">
          <div className="max-w-6xl mx-auto px-6 sm:px-8 py-14 sm:py-20">
            <div className="max-w-3xl">
              <p className="text-xs sm:text-sm font-medium text-slate-500 tracking-wide">
                ChileDAO <span aria-hidden="true">·</span> Reuniones de los martes{' '}
                <span aria-hidden="true">·</span> Padrón abierto
              </p>

              <h1 className="mt-4 font-display text-3xl sm:text-5xl font-bold tracking-tight text-[#1E3A5F] leading-[1.12] [text-wrap:balance]">
                Registro público de participación de ChileDAO
              </h1>

              <p className="mt-5 text-base sm:text-lg text-slate-600 leading-relaxed max-w-2xl">
                Cada martes nos reunimos en Discord para construir comunidad. Este registro público
                convierte tu asistencia real en poder de voto verificable, sin planillas editables ni
                necesidad de comprar nada.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-4">
                {!connected ? (
                  <button
                    type="button"
                    onClick={() => setWalletModalVisible(true)}
                    className="px-6 py-3 text-sm sm:text-base font-semibold text-white bg-[#1E3A5F] hover:bg-[#162D4A] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E3A5F]"
                  >
                    Conectar cuenta
                  </button>
                ) : (
                  <a
                    href={isAdmin ? '#panel-admin' : '#mi-participacion'}
                    className="px-6 py-3 text-sm sm:text-base font-semibold text-white bg-[#1E3A5F] hover:bg-[#162D4A] rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    {isAdmin ? 'Ir al panel del admin' : 'Ver mi participación'}
                  </a>
                )}

                <a
                  href="#ranking-publico"
                  className="px-5 py-3 text-sm sm:text-base font-semibold text-[#1E3A5F] bg-white hover:bg-slate-50 border border-slate-300 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  Ver ranking público
                </a>
              </div>
            </div>

            {/* Franja de cifras generales del registro */}
            <div className="mt-12 pt-8 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-8">
              <div>
                <p className="text-xs font-medium text-slate-500">Cuentas registradas</p>
                <p className="mt-1.5 text-2xl sm:text-3xl font-bold text-[#0F172A] tabular-nums">
                  {loadingRegistry ? '—' : records.length.toLocaleString('es-CL')}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-slate-500">Asistencias acumuladas</p>
                <p className="mt-1.5 text-2xl sm:text-3xl font-bold text-[#0F172A] tabular-nums">
                  {loadingRegistry ? '—' : formatBn(totalAttendance)}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-slate-500">Poder de voto total</p>
                <p className="mt-1.5 text-2xl sm:text-3xl font-bold text-[#1E3A5F] tabular-nums">
                  {loadingRegistry ? '—' : `${formatBn(totalAttendance)} votos`}
                </p>
              </div>
            </div>

            {/* ¿Cómo funciona? en 3 pasos */}
            <div id="como-funciona" className="mt-14 pt-12 border-t border-slate-200">
              <h2 className="font-display text-xl sm:text-2xl font-bold text-[#0F172A]">
                ¿Cómo funciona?
              </h2>
              <div className="mt-6 grid grid-cols-1 md:grid-cols-3 gap-8">
                <div className="pt-4 border-t border-slate-200 md:border-t-0 md:pt-0">
                  <p className="font-mono text-xs font-semibold text-[#1E3A5F]">01</p>
                  <h3 className="mt-2 font-display text-base font-semibold text-[#0F172A]">
                    Participa los martes en Discord
                  </h3>
                  <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                    Asiste a las reuniones semanales de ChileDAO y comparte tu cuenta pública con la
                    coordinación.
                  </p>
                </div>

                <div className="pt-4 border-t border-slate-200 md:border-t-0 md:pt-0">
                  <p className="font-mono text-xs font-semibold text-[#1E3A5F]">02</p>
                  <h3 className="mt-2 font-display text-base font-semibold text-[#0F172A]">
                    Registro público verificable
                  </h3>
                  <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                    La cuenta administradora marca tu asistencia una vez por sesión, sumando +1 de
                    forma transparente e inmutable.
                  </p>
                </div>

                <div className="pt-4 border-t border-slate-200 md:border-t-0 md:pt-0">
                  <p className="font-mono text-xs font-semibold text-[#1E3A5F]">03</p>
                  <h3 className="mt-2 font-display text-base font-semibold text-[#0F172A]">
                    Respaldo para votar en Discord
                  </h3>
                  <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                    Tus asistencias determinan tu poder de voto en el ranking público para las
                    decisiones de la comunidad.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        <div className="max-w-6xl mx-auto px-6 sm:px-8 py-12 space-y-12">
          {/* Aviso de inicialización si el registro aún no ha sido creado */}
          {configExists === false && (
            <section className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-6">
                <div className="max-w-2xl">
                  <h2 className="font-display text-lg font-bold text-[#1E3A5F]">
                    Inicialización inicial del registro
                  </h2>
                  <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">
                    El registro público aún no tiene una cuenta administradora asignada. Quien
                    realice este primer paso quedará configurado como único administrador.
                  </p>
                </div>
                {connected ? (
                  <button
                    type="button"
                    disabled={initializingConfig}
                    onClick={handleInitialize}
                    className="px-5 py-2.5 text-sm font-semibold text-white bg-[#1E3A5F] hover:bg-[#162D4A] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {initializingConfig ? 'Inicializando...' : 'Inicializar registro'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setWalletModalVisible(true)}
                    className="px-5 py-2.5 text-sm font-semibold text-white bg-[#1E3A5F] hover:bg-[#162D4A] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Conectar cuenta
                  </button>
                )}
              </div>
            </section>
          )}

          {/* --------------------------------------------------------------- */}
          {/* PANTALLA 2: PANEL DEL ADMIN (Solo visible para config.admin)    */}
          {/* --------------------------------------------------------------- */}
          {isAdmin && (
            <section
              id="panel-admin"
              className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8"
            >
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4 pb-6 border-b border-slate-200">
                <div>
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#1E3A5F]">
                    <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                    <span>Acceso de coordinación habilitado</span>
                  </div>
                  <h2 className="mt-2 font-display text-2xl font-bold text-[#0F172A]">
                    Panel del admin
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    Ingresa la cuenta de un participante para sumar +1 asistencia y +1 de poder de
                    voto.
                  </p>
                </div>
              </div>

              <form onSubmit={handleRecordAttendance} className="mt-6">
                <label
                  htmlFor="attendee-account"
                  className="block text-sm font-semibold text-slate-800"
                >
                  Cuenta del participante
                </label>
                <div className="mt-2 flex flex-col sm:flex-row gap-3">
                  <input
                    id="attendee-account"
                    type="text"
                    value={attendeeInput}
                    onChange={(e) => setAttendeeInput(e.target.value)}
                    placeholder="Pega aquí la dirección de cuenta del asistente"
                    autoComplete="off"
                    spellCheck={false}
                    className="flex-1 px-4 py-2.5 text-sm font-mono bg-slate-50 border border-slate-300 rounded-lg text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:border-[#1E3A5F] focus:ring-2 focus:ring-[#1E3A5F]/15"
                  />
                  <button
                    type="submit"
                    disabled={submittingMark}
                    className="px-6 py-2.5 text-sm font-semibold text-white bg-[#1E3A5F] hover:bg-[#162D4A] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E3A5F]"
                  >
                    {submittingMark ? 'Registrando...' : 'Marcar asistencia'}
                  </button>
                </div>
              </form>

              {adminFeedback && (
                <div
                  role="status"
                  className={`mt-4 px-4 py-3 rounded-lg border flex items-start gap-3 text-sm ${
                    adminFeedback.type === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-red-50 border-red-200 text-red-900'
                  }`}
                >
                  {adminFeedback.type === 'success' ? (
                    <CheckCircle2
                      className="w-4 h-4 text-emerald-700 mt-0.5 shrink-0"
                      aria-hidden="true"
                    />
                  ) : (
                    <AlertCircle
                      className="w-4 h-4 text-red-700 mt-0.5 shrink-0"
                      aria-hidden="true"
                    />
                  )}
                  <span>{adminFeedback.message}</span>
                </div>
              )}

              {/* Lista de marcas recientes de la sesión */}
              <div className="mt-8 pt-6 border-t border-slate-200">
                <h3 className="text-sm font-semibold text-slate-800">
                  Marcas recientes en esta sesión
                </h3>
                {recentMarks.length === 0 ? (
                  <p className="mt-2 text-sm text-slate-500">
                    Aún no has marcado asistencias durante esta sesión.
                  </p>
                ) : (
                  <ul className="mt-3 divide-y divide-slate-100">
                    {recentMarks.map((mark, idx) => (
                      <li
                        key={`${mark.wallet}-${idx}`}
                        className="py-2.5 flex items-center justify-between gap-4 text-sm"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="font-mono text-slate-800 truncate">{mark.wallet}</span>
                        </div>
                        <div className="flex items-center gap-4 shrink-0 text-xs sm:text-sm text-slate-600 tabular-nums">
                          {mark.countAfter !== null && (
                            <span className="font-semibold text-[#1E3A5F]">
                              Total: {formatBn(mark.countAfter)}
                            </span>
                          )}
                          <span className="text-slate-400">{mark.recordedAt}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          )}

          {/* --------------------------------------------------------------- */}
          {/* PANTALLA 4: MI PARTICIPACIÓN                                    */}
          {/* --------------------------------------------------------------- */}
          <section
            id="mi-participacion"
            className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8"
          >
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
              <div className="max-w-xl">
                <h2 className="font-display text-2xl font-bold text-[#0F172A]">
                  Mi participación
                </h2>
                <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                  Tu poder de voto es igual al número de asistencias registradas en las reuniones de
                  los martes. Cada participación confirmada suma +1 voto en el padrón público para
                  las decisiones en Discord.
                </p>
              </div>

              {!connected || !publicKey ? (
                <div className="flex flex-col sm:flex-row sm:items-center gap-4 pt-4 lg:pt-0 border-t lg:border-t-0 border-slate-200">
                  <p className="text-sm text-slate-500">
                    Conecta tu cuenta para revisar tus asistencias y poder de voto.
                  </p>
                  <button
                    type="button"
                    onClick={() => setWalletModalVisible(true)}
                    className="px-5 py-2.5 text-sm font-semibold text-white bg-[#1E3A5F] hover:bg-[#162D4A] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Conectar cuenta
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-6 sm:gap-10 pt-4 lg:pt-0 border-t lg:border-t-0 border-slate-200 shrink-0">
                  <div>
                    <p className="text-xs font-medium text-slate-500">Asistencias</p>
                    <p className="mt-1 text-3xl font-bold text-[#0F172A] tabular-nums">
                      {userEntry ? formatBn(userEntry.count) : '0'}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs font-medium text-slate-500">Poder de voto</p>
                    <p className="mt-1 text-3xl font-bold text-[#1E3A5F] tabular-nums">
                      {userEntry ? formatBn(userEntry.votingPower) : '0'}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                      {userEntry
                        ? `${computeSharePercent(userEntry.count, totalAttendance)} del total`
                        : 'Sin votos aún'}
                    </p>
                  </div>
                  <div className="col-span-2 sm:col-span-1">
                    <p className="text-xs font-medium text-slate-500">Posición</p>
                    <p className="mt-1 text-3xl font-bold text-[#0F172A] tabular-nums">
                      {userRankIndex >= 0 ? `#${userRankIndex + 1}` : '—'}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {userRankIndex >= 0
                        ? `de ${records.length} ${records.length === 1 ? 'cuenta' : 'cuentas'}`
                        : 'Sin asistencias aún'}
                    </p>
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* --------------------------------------------------------------- */}
          {/* PANTALLA 3: RANKING PÚBLICO                                     */}
          {/* --------------------------------------------------------------- */}
          <section
            id="ranking-publico"
            className="bg-white border border-slate-200 rounded-xl overflow-hidden"
          >
            <div className="p-6 sm:p-8 border-b border-slate-200 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
              <div>
                <h2 className="font-display text-2xl font-bold text-[#0F172A]">
                  Ranking público
                </h2>
                <p className="mt-1 text-sm text-slate-600">
                  Padrón abierto de cuentas ordenado de mayor a menor participación.
                </p>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                <div className="relative">
                  <Search
                    className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Buscar cuenta..."
                    aria-label="Buscar cuenta en el ranking"
                    className="w-full sm:w-64 pl-9 pr-3 py-2 text-sm bg-slate-50 border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#1E3A5F] focus:ring-2 focus:ring-[#1E3A5F]/15"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => void loadRegistry()}
                  disabled={loadingRegistry}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-semibold text-[#1E3A5F] bg-white hover:bg-slate-50 border border-slate-300 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw
                    className={`w-4 h-4 ${loadingRegistry ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>Actualizar</span>
                </button>
              </div>
            </div>

            {/* Tarjeta destacada del usuario conectado en la parte superior del ranking */}
            {connected && publicKey && (
              <div className="px-6 sm:px-8 py-5 bg-[#EEF3F8] border-b border-slate-200">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                  <div className="flex items-start sm:items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-lg bg-[#1E3A5F] text-white flex items-center justify-center shrink-0">
                      <UserCheck className="w-4 h-4" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[#1E3A5F]">
                        Tu cuenta en el registro público
                        {userRankIndex >= 0 ? ` · Posición #${userRankIndex + 1}` : ''}
                      </p>
                      <p className="font-mono text-sm text-[#0F172A] truncate mt-0.5">
                        {publicKey.toBase58()}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-8 shrink-0 tabular-nums">
                    <div>
                      <p className="text-xs text-slate-600">Asistencias</p>
                      <p className="text-lg font-bold text-[#0F172A]">
                        {userEntry ? formatBn(userEntry.count) : '0'}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-600">Poder de voto</p>
                      <p className="text-lg font-bold text-[#1E3A5F]">
                        {userEntry ? formatBn(userEntry.votingPower) : '0'}{' '}
                        <span className="text-xs font-medium text-slate-600">
                          ({userEntry ? computeSharePercent(userEntry.count, totalAttendance) : '0,0%'})
                        </span>
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Estados de carga, error, vacío o tabla */}
            {registryError ? (
              <div className="p-10 text-center">
                <AlertCircle className="w-8 h-8 text-red-600 mx-auto" aria-hidden="true" />
                <p className="mt-3 text-sm font-medium text-slate-800">{registryError}</p>
                <button
                  type="button"
                  onClick={() => void loadRegistry()}
                  className="mt-4 px-4 py-2 text-sm font-semibold text-white bg-[#1E3A5F] hover:bg-[#162D4A] rounded-lg transition-colors cursor-pointer"
                >
                  Reintentar
                </button>
              </div>
            ) : loadingRegistry ? (
              <div className="p-6 sm:p-8 space-y-3" aria-busy="true" aria-label="Cargando ranking">
                {[0, 1, 2, 3].map((skeleton) => (
                  <div
                    key={skeleton}
                    className="h-11 bg-slate-100 rounded-lg animate-pulse"
                  />
                ))}
              </div>
            ) : filteredRecords.length === 0 ? (
              <div className="p-12 text-center">
                <p className="text-sm font-medium text-slate-800">
                  {records.length === 0
                    ? 'Todavía no hay asistencias registradas en el padrón público.'
                    : 'No se encontraron cuentas que coincidan con tu búsqueda.'}
                </p>
                {records.length === 0 && isAdmin && (
                  <a
                    href="#panel-admin"
                    className="mt-4 inline-block px-4 py-2 text-sm font-semibold text-white bg-[#1E3A5F] hover:bg-[#162D4A] rounded-lg transition-colors"
                  >
                    Marcar primera asistencia
                  </a>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                      <th scope="col" className="py-3.5 pl-6 sm:pl-8 pr-4 w-16">
                        #
                      </th>
                      <th scope="col" className="py-3.5 px-4">
                        Cuenta
                      </th>
                      <th scope="col" className="py-3.5 px-4 text-right">
                        Asistencias
                      </th>
                      <th scope="col" className="py-3.5 pl-4 pr-6 sm:pr-8 text-right">
                        Poder de voto
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-sm">
                    {filteredRecords.map((entry) => {
                      const walletStr = entry.wallet.toBase58();
                      const globalRank =
                        records.findIndex((item) => item.wallet.equals(entry.wallet)) + 1;
                      const isCurrentUser = Boolean(publicKey && entry.wallet.equals(publicKey));
                      const isEntryAdmin = Boolean(configAdmin && entry.wallet.equals(configAdmin));
                      const shareText = computeSharePercent(entry.count, totalAttendance);

                      return (
                        <tr
                          key={walletStr}
                          className={`transition-colors ${
                            isCurrentUser ? 'bg-[#EEF3F8]/70' : 'hover:bg-slate-50'
                          }`}
                        >
                          <td className="py-3.5 pl-6 sm:pl-8 pr-4 font-mono text-xs text-slate-500 tabular-nums">
                            {globalRank}
                          </td>
                          <td className="py-3.5 px-4">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                className="font-mono text-xs sm:text-sm text-[#0F172A]"
                                title={walletStr}
                              >
                                <span className="hidden md:inline">{walletStr}</span>
                                <span className="md:hidden">{shortenAddress(walletStr, 6)}</span>
                              </span>

                              <button
                                type="button"
                                onClick={() => void handleCopy(walletStr)}
                                aria-label={`Copiar cuenta ${walletStr}`}
                                className="p-1 text-slate-400 hover:text-[#1E3A5F] transition-colors cursor-pointer shrink-0"
                              >
                                {copiedKey === walletStr ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-700" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>

                              {(isCurrentUser || isEntryAdmin) && (
                                <span className="text-xs font-medium text-[#1E3A5F] whitespace-nowrap shrink-0">
                                  {isCurrentUser && isEntryAdmin
                                    ? '· Tu cuenta · Admin'
                                    : isCurrentUser
                                    ? '· Tu cuenta'
                                    : '· Admin'}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-3.5 px-4 text-right font-semibold text-[#0F172A] tabular-nums">
                            {formatBn(entry.count)}
                          </td>
                          <td className="py-3.5 pl-4 pr-6 sm:pr-8 text-right tabular-nums">
                            <span className="font-semibold text-[#1E3A5F]">
                              {formatBn(entry.votingPower)}
                            </span>
                            <span className="ml-2 text-xs text-slate-500">({shareText})</span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </main>

      <footer className="bg-white border-t border-slate-200 mt-12">
        <div className="max-w-6xl mx-auto px-6 sm:px-8 py-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs text-slate-500">
          <p>ChileDAO-Gob · Registro público de participación</p>
          <p>Las votaciones comunitarias se realizan en Discord con base en este padrón.</p>
        </div>
      </footer>
    </div>
  );
}

export default function App() {
  const wallets = useMemo(() => [new PhantomWalletAdapter()], []);

  return (
    <ConnectionProvider endpoint={DEVNET_ENDPOINT}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>
          <ChileDaoGobApp />
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
