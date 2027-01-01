// Pagos al equipo: cuanto le toca a cada profesional por lo que atendio.
// Apagado por defecto: muchas trabajan solas en su casa y no lo necesitan. El
// pago no se anota solo; la duena lo anota como gasto si quiere.
// Los ajustes viven en config.rates.equipo, como las tasas por fecha: el
// servidor guarda rates entero, asi no hace falta tocar la base.
function Team() {
    const { state, actions } = useFinanceApp();
    const mainCurrency = state.config.mainCurrency || 'CUP';
    const ajustesEquipo = state.config.rates?.equipo || {};
    const activo = ajustesEquipo.activo === true;
    const ajustes = ajustesEquipo.ajustes || {};
    const cacheKey = `roma_finanzas_equipo_${state.business?.id || ''}`;

    const [equipo, setEquipo] = React.useState(() => {
        try { return JSON.parse(window.localStorage.getItem(cacheKey) || 'null'); } catch (error) { return null; }
    });
    const [cargando, setCargando] = React.useState(false);
    const [aviso, setAviso] = React.useState('');
    const [periodo, setPeriodo] = React.useState('semana');
    const [borradores, setBorradores] = React.useState({});
    const [anotando, setAnotando] = React.useState('');

    const cargar = React.useCallback(async () => {
        setCargando(true);
        setAviso('');
        try {
            const datos = await cargarEquipoDeFinanzas();
            if (datos === null) {
                setAviso('El servidor todavía no tiene esta función. Avísale a Roma.');
            } else {
                setEquipo(datos);
                try { window.localStorage.setItem(cacheKey, JSON.stringify(datos)); } catch (error) { /* sin copia en el teléfono */ }
            }
        } catch (error) {
            setAviso(equipo ? 'Sin conexión: se ve lo último que se cargó.' : 'Necesitas internet para cargar tu equipo la primera vez.');
        } finally {
            setCargando(false);
        }
    }, [cacheKey, equipo]);

    React.useEffect(() => {
        if (activo) cargar();
    }, [activo]);

    const hoy = getTodayKey();
    const hoyFecha = new Date(`${hoy}T12:00:00`);
    const rangos = {
        hoy: { from: hoy, to: hoy, etiqueta: 'hoy' },
        semana: { from: addDaysToKey(hoy, -((hoyFecha.getDay() + 6) % 7)), to: hoy, etiqueta: 'esta semana' },
        mes: { ...getMonthBounds(hoy), etiqueta: hoyFecha.toLocaleDateString('es-CU', { month: 'long' }) }
    };
    const rango = rangos[periodo];
    const filas = equipo ? buildPagosEquipo(state, equipo, ajustes, rango) : [];

    const guardarAjustes = async (cambios) => {
        try {
            await actions.updateConfig({
                rates: { ...state.config.rates, equipo: { ...ajustesEquipo, ...cambios } },
                ratesUpdatedAt: state.config.ratesUpdatedAt
            });
        } catch (error) {
            setAviso(error.message || 'No se pudo guardar.');
        }
    };

    const cambiarAjuste = (id, campo, valor) => {
        const siguiente = { ...(ajustes[id] || {}), ...(borradores[id] || {}), [campo]: valor };
        setBorradores((actual) => ({ ...actual, [id]: siguiente }));
        if (campo === 'modo' || campo === 'periodo') {
            guardarAjustes({ ajustes: { ...ajustes, [id]: siguiente } });
        }
    };
    // Al salir del campo se guarda. El porcentaje se deja entre 0 y 100 y el
    // campo ensena el numero corregido, para que se vea que se ajusto.
    const guardarNumero = (id) => {
        if (!borradores[id]) return;
        const borrador = { ...borradores[id] };
        if (borrador.porcentaje !== undefined && borrador.porcentaje !== '') {
            const limitado = limitarPorcentajeComision(borrador.porcentaje);
            if (limitado !== toNumber(borrador.porcentaje)) {
                setAviso('La comisión va de 0 a 100 %. La dejé en ' + limitado + ' %.');
            }
            borrador.porcentaje = limitado;
            setBorradores((actual) => ({ ...actual, [id]: borrador }));
        }
        guardarAjustes({ ajustes: { ...ajustes, [id]: borrador } });
    };
    const valor = (id, campo) => (borradores[id]?.[campo] ?? ajustes[id]?.[campo] ?? '');

    // Solo se anota lo que falta: lo ya anotado en este periodo se descuenta
    // (buildPagosEquipo). Mientras se guarda, el boton queda apagado.
    const anotarPago = async (fila) => {
        const monto = fila.falta;
        if (monto <= 0 || anotando) return;
        setAnotando(fila.id);
        try {
            await actions.addExpense({
                date: hoy,
                type: 'cotidiano',
                category: 'Comisión',
                description: `${prefijoPagoEquipo(fila.nombre)}${rango.etiqueta})`,
                amount: monto,
                currency: mainCurrency,
                usefulLifeMonths: null,
                depreciationNote: ''
            });
            setAviso(`Anotado: ${formatMoney(monto, mainCurrency)} a ${fila.nombre}, como gasto de hoy.`);
        } catch (error) {
            setAviso(error.message || 'No se pudo anotar el pago.');
        } finally {
            setAnotando('');
        }
    };

    const copiar = async (fila) => {
        const texto = fila.modo === 'renta'
            ? `${fila.nombre}: atendiste ${fila.citas} cita(s) ${rango.etiqueta} y cobraste ${formatMoney(fila.cobrado, mainCurrency)}. La renta acordada es ${formatMoney(fila.renta, mainCurrency)} por ${fila.periodoRenta}.`
            : `${fila.nombre}: atendiste ${fila.citas} cita(s) ${rango.etiqueta} y se cobraron ${formatMoney(fila.cobrado, mainCurrency)}. Te tocan ${formatMoney(fila.leToca, mainCurrency)} (${fila.porcentaje} %)${fila.propinas > 0 ? `, más ${formatMoney(fila.propinas, mainCurrency)} de propinas` : ''}.${fila.pagado > 0 ? ` Ya te pagué ${formatMoney(fila.pagado, mainCurrency)}${fila.falta > 0 ? `; faltan ${formatMoney(fila.falta, mainCurrency)}` : ''}.` : ''}`;
        try {
            await navigator.clipboard.writeText(texto);
            setAviso('Copiado. Pégalo en WhatsApp.');
        } catch (error) {
            setAviso('No se pudo copiar automáticamente.');
        }
    };

    if (!activo) {
        return (
            <div className="p-4 space-y-4" data-name="team" data-file="views/Team.js">
                <div className="card p-5 space-y-3">
                    <h2 className="text-xl font-black text-gray-900">¿Trabajas con otras profesionales?</h2>
                    <p className="text-sm text-gray-600">
                        Si en tu salón trabajan otras personas, aquí ves cuántas citas atendió cada una y cuánto le toca: por comisión o por renta de sillón.
                    </p>
                    <p className="text-sm text-gray-600">Si trabajas sola, no lo necesitas: déjalo apagado.</p>
                    <button type="button" className="btn-primary w-full" onClick={() => guardarAjustes({ activo: true })}>
                        Activar pagos al equipo
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="p-4 space-y-4" data-name="team" data-file="views/Team.js">
            <div className="flex gap-2" role="group" aria-label="Periodo">
                {[['hoy', 'Hoy'], ['semana', 'Semana'], ['mes', 'Mes']].map(([id, etiqueta]) => (
                    <button
                        key={id}
                        type="button"
                        aria-pressed={periodo === id}
                        onClick={() => setPeriodo(id)}
                        className={`flex-1 px-3 py-2 rounded-full border text-sm font-bold ${periodo === id ? 'border-[var(--primary)] bg-[var(--primary-light)] text-gray-900' : 'border-gray-200 bg-white text-gray-700'}`}
                    >
                        {etiqueta}
                    </button>
                ))}
            </div>

            {cargando && !equipo && <div className="card p-4 text-sm text-gray-600">Cargando tu equipo...</div>}
            {aviso && <div className="bg-amber-50 border border-amber-100 text-amber-800 rounded-xl p-3 text-sm">{aviso}</div>}
            {equipo && filas.length === 0 && (
                <div className="card p-4 text-sm text-gray-600">No hay profesionales en tu agenda de RservasRoma.</div>
            )}

            {filas.map((fila) => (
                <div key={fila.id} className="card p-4 space-y-3">
                    <div className="flex items-baseline justify-between gap-3">
                        <h3 className="text-lg font-black text-gray-900">{fila.nombre}</h3>
                        <p className="text-sm text-gray-500">{fila.citas} cita(s) · {formatMoney(fila.cobrado, mainCurrency)}</p>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                        <label className="block">
                            <span className="label">Cómo le pagas</span>
                            <select className="input-field" value={valor(fila.id, 'modo') || 'nada'} onChange={(event) => cambiarAjuste(fila.id, 'modo', event.target.value)}>
                                <option value="nada">No calcular</option>
                                <option value="comision">Comisión</option>
                                <option value="renta">Renta</option>
                            </select>
                        </label>
                        {fila.modo === 'comision' && (
                            <label className="block">
                                <span className="label">Porcentaje (0 a 100)</span>
                                <input type="text" inputMode="decimal" className="input-field" placeholder="40" value={valor(fila.id, 'porcentaje')}
                                    onChange={(event) => cambiarAjuste(fila.id, 'porcentaje', event.target.value)} onBlur={() => guardarNumero(fila.id)} />
                            </label>
                        )}
                        {fila.modo === 'renta' && (
                            <label className="block">
                                <span className="label">Renta ({mainCurrency})</span>
                                <input type="text" inputMode="decimal" className="input-field" placeholder="5000" value={valor(fila.id, 'renta')}
                                    onChange={(event) => cambiarAjuste(fila.id, 'renta', event.target.value)} onBlur={() => guardarNumero(fila.id)} />
                            </label>
                        )}
                    </div>
                    {fila.modo === 'renta' && (
                        <label className="block">
                            <span className="label">Cada</span>
                            <select className="input-field" value={valor(fila.id, 'periodo') || 'semana'} onChange={(event) => cambiarAjuste(fila.id, 'periodo', event.target.value)}>
                                <option value="semana">Semana</option>
                                <option value="mes">Mes</option>
                            </select>
                        </label>
                    )}

                    {fila.modo === 'comision' && (
                        <div className="rounded-xl bg-gray-50 border border-gray-100 p-3">
                            <div className="flex justify-between items-baseline">
                                <span className="font-bold text-gray-900">Le toca {rango.etiqueta}</span>
                                <strong className="text-xl font-black text-gray-900">{formatMoney(fila.leToca, mainCurrency)}</strong>
                            </div>
                            {fila.pagado > 0 && (
                                <p className="text-sm font-bold text-green-700 mt-1">
                                    Ya le anotaste {formatMoney(fila.pagado, mainCurrency)}. {fila.falta > 0 ? `Faltan ${formatMoney(fila.falta, mainCurrency)}.` : 'No le debes nada.'}
                                </p>
                            )}
                            {fila.propinas > 0 && <p className="text-xs text-pink-600 mt-1">Más {formatMoney(fila.propinas, mainCurrency)} de propinas, enteras suyas.</p>}
                        </div>
                    )}
                    {fila.modo === 'renta' && (
                        <div className="rounded-xl bg-gray-50 border border-gray-100 p-3 text-sm text-gray-700">
                            Te paga {formatMoney(fila.renta, mainCurrency)} por {fila.periodoRenta}. Lo que cobra es suyo.
                        </div>
                    )}

                    {fila.modo !== 'nada' && (
                        <div className="grid grid-cols-2 gap-2">
                            <button type="button" className="btn-secondary" onClick={() => copiar(fila)}>Copiar para WhatsApp</button>
                            {fila.modo === 'comision' && (
                                <button type="button" className="btn-primary" disabled={fila.falta <= 0 || Boolean(anotando)} onClick={() => anotarPago(fila)}>
                                    {anotando === fila.id ? 'Anotando...' : fila.pagado > 0 && fila.falta > 0 ? 'Anotar lo que falta' : 'Anotar el pago'}
                                </button>
                            )}
                        </div>
                    )}
                </div>
            ))}

            <p className="text-xs text-gray-500">
                Cuentan las citas de tu agenda; los cobros anotados a mano no dicen quién atendió. El pago solo se anota como gasto si tocas «Anotar el pago»; si borras ese gasto, vuelve a salir como pendiente.
            </p>
            <div className="flex justify-between gap-3">
                <button type="button" className="text-sm font-bold text-gray-600 underline" onClick={cargar} disabled={cargando}>
                    {cargando ? 'Cargando...' : 'Volver a cargar el equipo'}
                </button>
                <button type="button" className="text-sm font-bold text-gray-500 underline" onClick={() => guardarAjustes({ activo: false })}>
                    Apagar
                </button>
            </div>
        </div>
    );
}
