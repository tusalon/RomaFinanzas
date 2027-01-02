// Pagos mensuales del mes pasado que faltan este mes, para anotarlos de un
// toque. Medido el 05-12-2026: solo 18 salones anotaron algun gasto en el mes,
// y sin gastos "te quedo" no significa nada.
function FijosDelMesCard() {
    const { state, actions } = useFinanceApp();
    const today = getTodayKey();
    const month = today.slice(0, 7);
    const hideKey = `roma_finanzas_fijos_omitidos_${state.business?.id || ''}_${month}`;
    const [hidden, setHidden] = React.useState(() => {
        try { return window.localStorage.getItem(hideKey) === '1'; } catch (error) { return false; }
    });
    const [amounts, setAmounts] = React.useState({});
    const [saving, setSaving] = React.useState(false);
    const [savedCount, setSavedCount] = React.useState(0);
    const pending = React.useMemo(() => (
        gastosFijosPendientesDelMes(state.expenseEntries || [], today)
    ), [state.expenseEntries, today]);

    if (savedCount > 0 && pending.length === 0) {
        return (
            <div className="bg-green-50 border border-green-100 text-green-700 rounded-2xl p-4 text-sm font-semibold">
                Listo: {savedCount} pago(s) del mes anotado(s).
            </div>
        );
    }
    if (hidden || pending.length === 0) return null;

    const monthName = new Date(`${month}-01T12:00:00`).toLocaleDateString('es-CU', { month: 'long' });
    const amountOf = (item) => (amounts[item.key] !== undefined ? amounts[item.key] : item.amount);

    const hide = () => {
        try { window.localStorage.setItem(hideKey, '1'); } catch (error) { /* sin almacenamiento: se oculta hasta recargar */ }
        setHidden(true);
    };

    const saveAll = async () => {
        if (saving) return;
        setSaving(true);
        let count = 0;
        try {
            for (const item of pending) {
                const amount = toNumber(amountOf(item));
                if (amount <= 0) continue;
                await actions.addExpense({
                    date: `${month}-01`,
                    type: 'fijo',
                    category: item.category,
                    description: item.description,
                    amount,
                    currency: item.currency,
                    usefulLifeMonths: null,
                    depreciationNote: ''
                });
                count += 1;
            }
        } finally {
            setSaving(false);
            setSavedCount(count);
        }
    };

    return (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 space-y-3">
            <div>
                <p className="text-xs font-black uppercase tracking-wide text-amber-700">Pagos de {monthName}</p>
                <p className="font-bold text-amber-950 mt-1">¿Ya pagaste lo de todos los meses?</p>
                <p className="text-sm text-amber-800 mt-1">El mes pasado anotaste estos pagos. Cambia el monto si este mes fue distinto.</p>
            </div>
            <div className="space-y-2">
                {pending.map((item) => (
                    <label key={item.key} className="flex items-center gap-3 bg-white rounded-xl p-3 border border-amber-100">
                        <span className="flex-1 min-w-0">
                            <span className="block font-bold text-gray-900 truncate">{item.description || item.category}</span>
                            <span className="block text-xs text-gray-500">{item.currency}</span>
                        </span>
                        <input
                            type="text"
                            inputMode="decimal"
                            aria-label={`Monto de ${item.description || item.category}`}
                            className="input-field !py-2 !w-28 text-right font-bold"
                            value={amountOf(item)}
                            onChange={(event) => setAmounts((current) => ({ ...current, [item.key]: event.target.value }))}
                        />
                    </label>
                ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={hide} className="btn-secondary">Ahora no</button>
                <button type="button" onClick={saveAll} disabled={saving} className="btn-primary">
                    {saving ? 'Anotando...' : `Anotar ${pending.length === 1 ? 'el pago' : `los ${pending.length}`}`}
                </button>
            </div>
        </div>
    );
}

// Atajos para lo que mas se anota. Cada uno deja el tipo y la categoria
// puestos: solo falta escribir cuanto.
const GASTOS_RAPIDOS = [
    { label: 'Material', type: 'cotidiano', category: 'Materiales de uso rápido' },
    { label: 'Combustible planta', type: 'cotidiano', category: 'Combustible de la planta' },
    { label: 'Transporte', type: 'cotidiano', category: 'Transporte' },
    { label: 'Corriente', type: 'fijo', category: 'Corriente' },
    { label: 'Renta', type: 'fijo', category: 'Renta' },
    { label: 'Impuestos ONAT', type: 'fijo', category: 'Impuestos ONAT' }
];

function Expenses() {
    const { state, actions } = useFinanceApp();
    const [form, setForm] = React.useState({
        date: getTodayKey(),
        category: 'Materiales de uso rápido',
        description: '',
        amount: 0,
        currency: state.config.mainCurrency,
        type: 'cotidiano',
        usefulLifeMonths: 12
    });
    const [savedMessage, setSavedMessage] = React.useState('');
    const [formError, setFormError] = React.useState('');
    const [editingId, setEditingId] = React.useState('');

    const selectedType = getExpenseTypeMeta(form.type);
    const categories = getExpenseCategories(form.type);
    const expenses = state.expenseEntries || [];
    const monthlyDepreciation = form.type === 'herramienta'
        ? getExpenseMonthlyDepreciation(form, state.config)
        : 0;

    const updateField = (field, value) => {
        setForm((current) => ({ ...current, [field]: value }));
    };

    const pickQuick = (quick) => {
        setForm((current) => ({ ...current, type: quick.type, category: quick.category }));
        window.setTimeout(() => document.getElementById('expense-amount')?.focus(), 0);
    };

    const selectType = (type) => {
        const nextCategories = getExpenseCategories(type);
        setForm((current) => ({
            ...current,
            type,
            category: nextCategories[0],
            usefulLifeMonths: type === 'herramienta' ? current.usefulLifeMonths || 12 : current.usefulLifeMonths
        }));
    };

    const submitExpense = async (event) => {
        event.preventDefault();
        setFormError('');
        if (!form.date || toNumber(form.amount) <= 0) {
            setFormError('Selecciona una fecha y escribe un monto mayor que cero.');
            return;
        }
        await actions.addExpense({
            ...form,
            id: editingId || undefined,
            amount: toNumber(form.amount),
            usefulLifeMonths: form.type === 'herramienta' ? Math.max(toNumber(form.usefulLifeMonths), 1) : null,
            depreciationNote: form.type === 'herramienta'
                ? `Depreciación mensual aproximada: ${formatMoney(monthlyDepreciation, state.config.mainCurrency)}`
                : ''
        });
        setSavedMessage(editingId ? 'Gasto actualizado.' : 'Gasto guardado.');
        setEditingId('');
        setForm((current) => ({
            ...current,
            date: getTodayKey(),
            description: '',
            amount: 0
        }));
    };

    const editExpense = (expense) => {
        setEditingId(expense.id);
        setSavedMessage('');
        setFormError('');
        setForm({
            date: expense.date || getTodayKey(),
            category: expense.category || getExpenseCategories(expense.type)[0],
            description: expense.description || '',
            amount: expense.amount,
            currency: expense.currency || state.config.mainCurrency,
            type: normalizeExpenseType(expense.type),
            usefulLifeMonths: expense.usefulLifeMonths || 12
        });
        window.scrollTo(0, 0);
    };

    const deleteExpense = async (expense) => {
        const confirmed = window.confirm(`Eliminar el gasto "${expense.description || expense.category || 'Gasto'}"?`);
        if (!confirmed) return;

        await actions.deleteExpense(expense.id);
        setSavedMessage('Gasto eliminado.');
    };

    return (
        <div className="form-screen p-4" data-name="expenses" data-file="views/Expenses.js">
            <div className="screen-intro screen-intro--expense mb-6 flex gap-3">
                <div className="icon-receipt text-red-600 mt-1"></div>
                <div>
                    <p className="text-sm font-semibold text-red-900">Anota el dinero que salió.</p>
                    <p className="text-sm text-red-800 mt-1">Elige una opción y escribe cuánto pagaste.</p>
                </div>
            </div>

            <div className="mb-6">
                <FijosDelMesCard />
            </div>

            <form className="space-y-5" onSubmit={submitExpense}>
                <div>
                    <label className="label">Lo más común</label>
                    <div className="flex flex-wrap gap-2">
                        {GASTOS_RAPIDOS.map((quick) => {
                            const active = form.type === quick.type && form.category === quick.category;
                            return (
                                <button
                                    key={quick.label}
                                    type="button"
                                    onClick={() => pickQuick(quick)}
                                    aria-pressed={active}
                                    className={`px-3 py-2 rounded-full border text-sm font-bold ${active ? 'border-[var(--primary)] bg-[var(--primary-light)] text-gray-900' : 'border-gray-200 bg-white text-gray-700'}`}
                                >
                                    {quick.label}
                                </button>
                            );
                        })}
                    </div>
                </div>

                <div>
                    <label className="label">Fecha</label>
                    <input type="date" className="input-field" value={form.date} onChange={(event) => updateField('date', event.target.value)} max={getTodayKey()} required />
                </div>
                <div>
                    <label className="label">¿Qué pagaste?</label>
                    <div className="grid grid-cols-3 gap-2">
                        {EXPENSE_TYPES.map((type) => (
                            <button
                                key={type.id}
                                type="button"
                                onClick={() => selectType(type.id)}
                                className={`text-center rounded-2xl border p-3 transition-colors ${form.type === type.id ? 'border-[var(--primary)] bg-[var(--primary-light)]' : 'border-gray-200 bg-white'}`}
                            >
                                <div className="flex flex-col items-center gap-2">
                                    <div className={`w-9 h-9 rounded-full flex items-center justify-center ${form.type === type.id ? 'bg-white text-[var(--primary)]' : 'bg-gray-100 text-gray-500'}`}>
                                        <div className={type.id === 'fijo' ? 'icon-calendar-days' : type.id === 'herramienta' ? 'icon-hammer' : 'icon-shopping-basket'}></div>
                                    </div>
                                    <p className="text-xs font-bold text-gray-900">{type.id === 'fijo' ? 'Pago mensual' : type.id === 'herramienta' ? 'Equipo' : 'Gasto del día'}</p>
                                </div>
                            </button>
                        ))}
                    </div>
                    <p className="text-xs text-gray-500 mt-2">{selectedType.description}</p>
                </div>

                <div>
                    <label className="label">Elige una categoría</label>
                    <select className="input-field" value={form.category} onChange={(event) => updateField('category', event.target.value)}>
                        {categories.map((category) => <option key={category}>{category}</option>)}
                    </select>
                </div>

                <div>
                    <label className="label">¿Qué compraste o pagaste?</label>
                    <input
                        type="text"
                        className="input-field"
                        placeholder={form.type === 'herramienta' ? 'Ej. Lámpara UV, alicate, mesa auxiliar' : 'Ej. Corriente, salario, café, galletas'}
                        value={form.description}
                        onChange={(event) => updateField('description', event.target.value)}
                    />
                </div>

                <div className="grid grid-cols-2 gap-4">
                    <div>
                        <label className="label">Monto pagado</label>
                        <input type="text"
                                id="expense-amount"
                                inputMode="decimal" className="input-field font-bold text-lg" placeholder="0.00" value={form.amount || ''} onChange={(event) => updateField('amount', event.target.value)} />
                    </div>
                    <div>
                        <label className="label">Moneda</label>
                        <select className="input-field" value={form.currency} onChange={(event) => updateField('currency', event.target.value)}>
                            {monedasParaElegir(form.currency).map((currency) => <option key={currency}>{currency}</option>)}
                        </select>
                    </div>
                </div>

                {form.type === 'herramienta' && (
                    <div className="bg-blue-50 border border-blue-100 rounded-2xl p-4 space-y-3">
                        <div>
                            <label className="label text-blue-900">¿Cuántos meses crees que durará?</label>
                            <div className="grid grid-cols-[1fr_auto] gap-3 items-center">
                                <input
                                    type="text"
                                inputMode="decimal"
                                    min="1"
                                    className="input-field bg-white"
                                    value={form.usefulLifeMonths}
                                    onChange={(event) => updateField('usefulLifeMonths', event.target.value)}
                                />
                                <span className="text-sm font-semibold text-blue-900">meses</span>
                            </div>
                        </div>

                        <div className="bg-white rounded-xl p-3 border border-blue-100">
                            <p className="text-xs text-blue-700 font-semibold">La app contará cada mes</p>
                            <p className="text-xl font-black text-blue-900 mt-1">{formatMoney(monthlyDepreciation, state.config.mainCurrency)}</p>
                            <p className="text-xs text-blue-700 mt-1">La app lo cuenta poco a poco para medir mejor la ganancia real.</p>
                        </div>
                    </div>
                )}

                {savedMessage && <div className="bg-green-50 border border-green-100 text-green-700 rounded-xl p-3 text-sm">{savedMessage}</div>}
                {formError && <div className="bg-red-50 border border-red-100 text-red-700 rounded-xl p-3 text-sm">{formError}</div>}
                {state.syncError && <div className="bg-orange-50 border border-orange-100 text-orange-700 rounded-xl p-3 text-sm">{state.syncError}</div>}

                <button type="submit" className="w-full bg-gray-900 text-white font-medium py-3 px-4 rounded-xl shadow-sm active:scale-[0.98] transition-transform duration-150 flex items-center justify-center gap-2 mt-6">
                    {editingId ? 'Actualizar gasto' : 'Guardar gasto'}
                </button>
            </form>

            {expenses.length > 0 && (
                <div className="card p-4 mt-6">
                    <h3 className="font-bold text-gray-900 mb-3">Gastos registrados</h3>
                    <div className="space-y-3">
                        {expenses.slice(0, 20).map((expense) => (
                            <div key={expense.id} className="rounded-xl bg-gray-50 border border-gray-100 p-3">
                                <div className="flex justify-between gap-3">
                                    <div className="min-w-0">
                                        <p className="font-bold text-gray-900 truncate">{expense.description || expense.category || 'Gasto'}</p>
                                        <p className="text-xs text-gray-500">{expense.date} - {getExpenseTypeMeta(expense.type).label}</p>
                                    </div>
                                    <div className="text-right shrink-0">
                                        <p className="font-black text-red-700">{formatMoney(expense.amount, expense.currency || state.config.mainCurrency)}</p>
                                        <div className="flex gap-2 mt-2">
                                            <button type="button" onClick={() => editExpense(expense)} className="text-xs font-bold text-gray-700 bg-white border border-gray-200 px-2 py-1 rounded-lg">Editar</button>
                                            <button type="button" onClick={() => deleteExpense(expense)} className="text-xs font-bold text-red-700 bg-red-50 px-2 py-1 rounded-lg">Eliminar</button>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}
