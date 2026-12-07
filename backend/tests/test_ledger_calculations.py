from datetime import date, time
from decimal import Decimal

from sqlalchemy.orm import Session

from app.core.security import hash_password
from app.models.transaction import PaymentMethod, Transaction, TransactionStatus, TransactionType
from app.models.user import User
from app.services.ledger_service import (
    calculate_daily_summary,
    get_recent_transactions,
    quantize_money,
)


def _create_user(db: Session, email: str) -> User:
    user = User(
        full_name="Test Owner",
        store_name="Addis Store",
        email=email,
        password_hash=hash_password("password123"),
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def _add_tx(
    db: Session,
    *,
    user_id: int,
    business_date: date,
    tx_type: TransactionType,
    amount: str,
    payment_method: PaymentMethod,
    description: str = "Entry",
    tx_time: time = time(10, 0),
    status: TransactionStatus = TransactionStatus.COMPLETED,
) -> Transaction:
    tx = Transaction(
        user_id=user_id,
        business_date=business_date,
        transaction_time=tx_time,
        type=tx_type.value,
        amount=Decimal(amount),
        description=description,
        category="Sales" if tx_type == TransactionType.INCOME else "Supplies",
        payment_method=payment_method.value,
        status=status.value,
    )
    db.add(tx)
    db.commit()
    db.refresh(tx)
    return tx


def test_income_only_day(db_session: Session) -> None:
    user = _create_user(db_session, "income_only@example.com")
    day = date(2025, 5, 20)
    _add_tx(db_session, user_id=user.id, business_date=day, tx_type=TransactionType.INCOME, amount="1250.00", payment_method=PaymentMethod.CASH)
    _add_tx(db_session, user_id=user.id, business_date=day, tx_type=TransactionType.INCOME, amount="850.50", payment_method=PaymentMethod.MOBILE_MONEY)

    summary = calculate_daily_summary(db_session, user_id=user.id, business_date=day)
    assert summary.total_income == Decimal("2100.50")
    assert summary.total_expenses == Decimal("0.00")
    assert summary.net_movement == Decimal("2100.50")
    assert summary.cash_income == Decimal("1250.00")
    assert summary.mobile_money_income == Decimal("850.50")
    assert summary.card_income == Decimal("0.00")
    assert summary.transaction_count == 2


def test_expense_only_day_produces_negative_net_movement(db_session: Session) -> None:
    user = _create_user(db_session, "expense_only@example.com")
    day = date(2025, 5, 20)
    _add_tx(db_session, user_id=user.id, business_date=day, tx_type=TransactionType.EXPENSE, amount="420.25", payment_method=PaymentMethod.CASH)
    _add_tx(db_session, user_id=user.id, business_date=day, tx_type=TransactionType.EXPENSE, amount="300.75", payment_method=PaymentMethod.CARD)

    summary = calculate_daily_summary(db_session, user_id=user.id, business_date=day)
    assert summary.total_income == Decimal("0.00")
    assert summary.total_expenses == Decimal("721.00")
    assert summary.net_movement == Decimal("-721.00")
    assert summary.cash_expenses == Decimal("420.25")
    assert summary.card_expenses == Decimal("300.75")
    assert summary.transaction_count == 2


def test_mixed_income_expenses_and_all_three_payment_methods(db_session: Session) -> None:
    user = _create_user(db_session, "mixed@example.com")
    day = date(2025, 5, 20)

    _add_tx(db_session, user_id=user.id, business_date=day, tx_type=TransactionType.INCOME, amount="21500.00", payment_method=PaymentMethod.CASH)
    _add_tx(db_session, user_id=user.id, business_date=day, tx_type=TransactionType.INCOME, amount="1650.00", payment_method=PaymentMethod.CARD)
    _add_tx(db_session, user_id=user.id, business_date=day, tx_type=TransactionType.INCOME, amount="2280.00", payment_method=PaymentMethod.MOBILE_MONEY)
    _add_tx(db_session, user_id=user.id, business_date=day, tx_type=TransactionType.EXPENSE, amount="8380.00", payment_method=PaymentMethod.CASH)
    _add_tx(db_session, user_id=user.id, business_date=day, tx_type=TransactionType.EXPENSE, amount="300.00", payment_method=PaymentMethod.CARD)
    _add_tx(db_session, user_id=user.id, business_date=day, tx_type=TransactionType.EXPENSE, amount="180.00", payment_method=PaymentMethod.MOBILE_MONEY)

    summary = calculate_daily_summary(db_session, user_id=user.id, business_date=day)
    assert summary.total_income == Decimal("25430.00")
    assert summary.total_expenses == Decimal("8860.00")
    assert summary.net_movement == Decimal("16570.00")
    assert summary.cash_income == Decimal("21500.00")
    assert summary.cash_expenses == Decimal("8380.00")
    assert summary.card_income == Decimal("1650.00")
    assert summary.card_expenses == Decimal("300.00")
    assert summary.mobile_money_income == Decimal("2280.00")
    assert summary.mobile_money_expenses == Decimal("180.00")
    assert summary.transaction_count == 6


def test_empty_business_date_returns_zero_decimals(db_session: Session) -> None:
    user = _create_user(db_session, "empty_day@example.com")
    summary = calculate_daily_summary(db_session, user_id=user.id, business_date=date(2025, 5, 20))

    assert summary.total_income == Decimal("0.00")
    assert summary.total_expenses == Decimal("0.00")
    assert summary.net_movement == Decimal("0.00")
    assert summary.cash_income == Decimal("0.00")
    assert summary.cash_expenses == Decimal("0.00")
    assert summary.card_income == Decimal("0.00")
    assert summary.card_expenses == Decimal("0.00")
    assert summary.mobile_money_income == Decimal("0.00")
    assert summary.mobile_money_expenses == Decimal("0.00")
    assert summary.transaction_count == 0


def test_multiple_business_dates_and_non_completed_isolation(db_session: Session) -> None:
    user = _create_user(db_session, "multi_dates@example.com")
    may19 = date(2025, 5, 19)
    may20 = date(2025, 5, 20)

    _add_tx(db_session, user_id=user.id, business_date=may19, tx_type=TransactionType.INCOME, amount="5000.00", payment_method=PaymentMethod.CASH)
    _add_tx(db_session, user_id=user.id, business_date=may20, tx_type=TransactionType.INCOME, amount="900.00", payment_method=PaymentMethod.CASH)
    _add_tx(db_session, user_id=user.id, business_date=may20, tx_type=TransactionType.INCOME, amount="700.00", payment_method=PaymentMethod.CARD, status=TransactionStatus.PENDING)
    _add_tx(db_session, user_id=user.id, business_date=may20, tx_type=TransactionType.EXPENSE, amount="100.00", payment_method=PaymentMethod.CASH, status=TransactionStatus.FAILED)

    summary_may20 = calculate_daily_summary(db_session, user_id=user.id, business_date=may20)
    assert summary_may20.total_income == Decimal("900.00")
    assert summary_may20.total_expenses == Decimal("0.00")
    assert summary_may20.transaction_count == 1

    summary_may19 = calculate_daily_summary(db_session, user_id=user.id, business_date=may19)
    assert summary_may19.total_income == Decimal("5000.00")
    assert summary_may19.transaction_count == 1


def test_user_isolation_in_calculation_service(db_session: Session) -> None:
    user_a = _create_user(db_session, "calc_a@example.com")
    user_b = _create_user(db_session, "calc_b@example.com")
    day = date(2025, 5, 20)

    _add_tx(db_session, user_id=user_a.id, business_date=day, tx_type=TransactionType.INCOME, amount="1000.00", payment_method=PaymentMethod.CASH)
    _add_tx(db_session, user_id=user_b.id, business_date=day, tx_type=TransactionType.INCOME, amount="7777.00", payment_method=PaymentMethod.CARD)

    summary_a = calculate_daily_summary(db_session, user_id=user_a.id, business_date=day)
    summary_b = calculate_daily_summary(db_session, user_id=user_b.id, business_date=day)

    assert summary_a.total_income == Decimal("1000.00")
    assert summary_a.card_income == Decimal("0.00")
    assert summary_a.transaction_count == 1

    assert summary_b.total_income == Decimal("7777.00")
    assert summary_b.cash_income == Decimal("0.00")
    assert summary_b.transaction_count == 1


def test_decimal_precision_and_half_up_rounding(db_session: Session) -> None:
    user = _create_user(db_session, "precision@example.com")
    day = date(2025, 5, 20)

    # Classic binary floating-point failure case (0.1 + 0.2) + large NUMERIC(12,2) values
    _add_tx(db_session, user_id=user.id, business_date=day, tx_type=TransactionType.INCOME, amount="0.10", payment_method=PaymentMethod.CASH)
    _add_tx(db_session, user_id=user.id, business_date=day, tx_type=TransactionType.INCOME, amount="0.20", payment_method=PaymentMethod.CASH)
    _add_tx(db_session, user_id=user.id, business_date=day, tx_type=TransactionType.INCOME, amount="999999999.99", payment_method=PaymentMethod.MOBILE_MONEY)
    _add_tx(db_session, user_id=user.id, business_date=day, tx_type=TransactionType.EXPENSE, amount="0.05", payment_method=PaymentMethod.CASH)

    summary = calculate_daily_summary(db_session, user_id=user.id, business_date=day)
    assert summary.cash_income == Decimal("0.30")
    assert summary.total_income == Decimal("1000000000.29")
    assert summary.net_movement == Decimal("1000000000.24")

    assert quantize_money(Decimal("10.005")) == Decimal("10.01")
    assert quantize_money(Decimal("10.004")) == Decimal("10.00")
    assert quantize_money(None) == Decimal("0.00")


def test_service_recalculates_after_edit_or_delete_and_orders_recent(db_session: Session) -> None:
    user = _create_user(db_session, "mutate_calc@example.com")
    day = date(2025, 5, 20)

    tx1 = _add_tx(db_session, user_id=user.id, business_date=day, tx_type=TransactionType.INCOME, amount="100.00", payment_method=PaymentMethod.CASH, description="Early", tx_time=time(8, 0))
    tx2 = _add_tx(db_session, user_id=user.id, business_date=day, tx_type=TransactionType.INCOME, amount="200.00", payment_method=PaymentMethod.CARD, description="Late", tx_time=time(11, 0))

    recent = get_recent_transactions(db_session, user_id=user.id, business_date=day, limit=5)
    assert [tx.id for tx in recent] == [tx2.id, tx1.id]

    # Edit tx1 amount and delete tx2
    tx1.amount = Decimal("350.00")
    db_session.delete(tx2)
    db_session.commit()

    updated_summary = calculate_daily_summary(db_session, user_id=user.id, business_date=day)
    assert updated_summary.total_income == Decimal("350.00")
    assert updated_summary.card_income == Decimal("0.00")
    assert updated_summary.transaction_count == 1
