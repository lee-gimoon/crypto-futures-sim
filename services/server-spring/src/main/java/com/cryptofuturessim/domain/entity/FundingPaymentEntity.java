package com.cryptofuturessim.domain.entity;

import com.cryptofuturessim.domain.enums.MarginMode;
import com.cryptofuturessim.domain.enums.PositionSide;
import com.cryptofuturessim.domain.enums.SymbolCode;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.FetchType;
import jakarta.persistence.ForeignKey;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.PrePersist;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import java.time.Instant;
import java.util.UUID;
import org.hibernate.annotations.OnDelete;
import org.hibernate.annotations.OnDeleteAction;

@Entity
@Table(
        name = "funding_payments",
        uniqueConstraints = {
                @UniqueConstraint(
                        name = "uk_funding_payments_user_symbol_time",
                        columnNames = {"user_id", "symbol", "funding_time"}
                )
        },
        indexes = {
                @Index(name = "idx_funding_payments_user_created_at", columnList = "user_id, created_at"),
                @Index(name = "idx_funding_payments_funding_time", columnList = "funding_time")
        }
)
public class FundingPaymentEntity {

    @Id
    @Column(name = "id", nullable = false, length = 64)
    private String id;

    @Column(name = "user_id", nullable = false, length = 64)
    private String userId;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(
            name = "user_id",
            nullable = false,
            insertable = false,
            updatable = false,
            foreignKey = @ForeignKey(name = "fk_funding_payments_user")
    )
    @OnDelete(action = OnDeleteAction.CASCADE)
    private UserEntity user;

    @Enumerated(EnumType.STRING)
    @Column(name = "symbol", nullable = false, length = 16)
    private SymbolCode symbol;

    @Enumerated(EnumType.STRING)
    @Column(name = "position_side", nullable = false, length = 16)
    private PositionSide positionSide;

    @Enumerated(EnumType.STRING)
    @Column(name = "margin_mode", nullable = false, length = 16)
    private MarginMode marginMode;

    @Column(name = "quantity", nullable = false)
    private double quantity;

    @Column(name = "mark_price", nullable = false)
    private double markPrice;

    @Column(name = "funding_rate", nullable = false)
    private double fundingRate;

    @Column(name = "amount", nullable = false)
    private double amount;

    @Column(name = "isolated_margin_delta", nullable = false)
    private double isolatedMarginDelta = 0.0;

    @Column(name = "funding_time", nullable = false)
    private Instant fundingTime;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt;

    public FundingPaymentEntity() {
    }

    @PrePersist
    void onCreate() {
        if (id == null) {
            id = UUID.randomUUID().toString();
        }
        if (createdAt == null) {
            createdAt = Instant.now();
        }
    }

    public String getId() {
        return id;
    }

    public void setId(String id) {
        this.id = id;
    }

    public String getUserId() {
        return userId;
    }

    public void setUserId(String userId) {
        this.userId = userId;
    }

    public UserEntity getUser() {
        return user;
    }

    public SymbolCode getSymbol() {
        return symbol;
    }

    public void setSymbol(SymbolCode symbol) {
        this.symbol = symbol;
    }

    public PositionSide getPositionSide() {
        return positionSide;
    }

    public void setPositionSide(PositionSide positionSide) {
        this.positionSide = positionSide;
    }

    public MarginMode getMarginMode() {
        return marginMode;
    }

    public void setMarginMode(MarginMode marginMode) {
        this.marginMode = marginMode;
    }

    public double getQuantity() {
        return quantity;
    }

    public void setQuantity(double quantity) {
        this.quantity = quantity;
    }

    public double getMarkPrice() {
        return markPrice;
    }

    public void setMarkPrice(double markPrice) {
        this.markPrice = markPrice;
    }

    public double getFundingRate() {
        return fundingRate;
    }

    public void setFundingRate(double fundingRate) {
        this.fundingRate = fundingRate;
    }

    public double getAmount() {
        return amount;
    }

    public void setAmount(double amount) {
        this.amount = amount;
    }

    public double getIsolatedMarginDelta() {
        return isolatedMarginDelta;
    }

    public void setIsolatedMarginDelta(double isolatedMarginDelta) {
        this.isolatedMarginDelta = isolatedMarginDelta;
    }

    public Instant getFundingTime() {
        return fundingTime;
    }

    public void setFundingTime(Instant fundingTime) {
        this.fundingTime = fundingTime;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public void setCreatedAt(Instant createdAt) {
        this.createdAt = createdAt;
    }
}
