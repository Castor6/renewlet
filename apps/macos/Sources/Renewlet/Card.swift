import SwiftUI

struct Card: View {
    let store: Store
    let settings: () -> Void
    @State private var hovering = false
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let items = store.items
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                HStack(spacing: 8) {
                    Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 26, height: 26)
                    Text("即将续费").font(.system(size: 16, weight: .semibold))
                    if store.lastUpdate != nil {
                        Text("\(items.count)").font(.system(size: 12, weight: .semibold, design: .rounded))
                            .padding(.horizontal, 7).padding(.vertical, 2)
                            .background(.primary.opacity(0.08), in: Capsule())
                    }
                    Spacer(minLength: 0)
                }
                .frame(maxHeight: .infinity)
                .contentShape(Rectangle()).help("按住拖动小组件")
                if hovering || store.busy {
                    icon(store.hidden ? "eye.slash" : "eye", store.hidden ? "显示金额" : "隐藏金额") {
                        store.hidden.toggle()
                    }
                    if store.busy {
                        ProgressView().controlSize(.small).frame(width: 21)
                    } else if store.site != nil {
                        icon("arrow.clockwise", "立即刷新") { Task { await store.refresh() } }
                    }
                }
                icon("gearshape", "设置", settings)
            }
            .padding(.horizontal, 16).frame(height: 52)

            if let failure = store.failure, store.lastUpdate == nil {
                if store.retryingNetwork {
                    message("exclamationmark.icloud", "暂时无法连接", "网络恢复后会自动重试。", "立即重试") {
                        Task { await store.refresh() }
                    }
                    .disabled(store.busy)
                } else {
                    message("exclamationmark.icloud", "同步失败", failure.localizedDescription, "检查连接", settings)
                }
            } else if store.site == nil {
                message("calendar.badge.clock", "连接你的订阅账本", "查看下一笔续费的日期和金额", "连接 Renewlet", settings)
            } else if store.lastUpdate == nil {
                Spacer()
                Text("正在同步订阅…").foregroundStyle(.secondary)
                Spacer()
            } else if items.isEmpty {
                Spacer()
                Image(systemName: "checkmark.circle").font(.largeTitle).foregroundStyle(.mint)
                Text("未来 \(store.days) 天暂无续费").padding(.top, 8)
                Spacer()
            } else {
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(items) { item in
                            RenewalRow(
                                item: item, now: store.now, hidden: store.hidden, showLogos: store.showLogos,
                                lastUpdate: store.lastUpdate
                            )
                            .contentShape(Rectangle())
                            .onTapGesture(count: 2) { store.openSite() }
                            .help("\(item.name) · \(item.date) · 双击打开 Renewlet")
                        }
                    }
                    .padding(.horizontal, 16)
                }
                .scrollBounceBehavior(.basedOnSize)
            }

            Divider().padding(.horizontal, 16)
            HStack(spacing: 6) {
                if store.site != nil {
                    Button {
                        store.openSite()
                    } label: {
                        Label("未来 \(store.days) 天", systemImage: "arrow.up.right.square")
                    }
                    .buttonStyle(.plain).background(WindowControl()).help("打开 Renewlet")
                } else {
                    Text("Renewlet").fontWeight(.medium)
                }
                Spacer()
                if store.failure != nil, store.lastUpdate != nil {
                    Label("刷新失败", systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                        .help("当前显示上次同步的内容")
                }
                if let date = store.lastUpdate {
                    Text(date, format: .dateTime.hour().minute()).monospacedDigit()
                        .help("上次同步：\(date.formatted())")
                }
                Image(systemName: "arrow.down.right")
                    .background(WindowControl(resize: true).frame(width: 34, height: 34)).help("拖动调整大小")
                    .padding(.leading, 4)
            }
            .foregroundStyle(.secondary).font(.system(size: 11))
            .padding(.horizontal, 18).frame(height: 38)
        }
        .background {
            let base = scheme == .dark ? Color(white: 0.09) : Color(white: 0.99)
            ZStack {
                Glass().opacity(store.opacity)
                base.opacity(store.opacity * 0.8)
                LinearGradient(
                    colors: [.mint.opacity(0.17), .clear, .teal.opacity(0.06)],
                    startPoint: .topLeading, endPoint: .bottomTrailing)
            }
        }
        .clipShape(.rect(cornerRadius: 24, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 24, style: .continuous).strokeBorder(.white.opacity(0.23))
                .allowsHitTesting(false)
        )
        .onHover { hovering = $0 }
        .animation(.easeOut(duration: 0.15), value: hovering)
    }

    private func icon(_ symbol: String, _ label: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).frame(width: 21, height: 24).contentShape(Rectangle())
        }.buttonStyle(.plain).background(WindowControl()).foregroundStyle(.secondary).help(label)
            .accessibilityLabel(label)
    }

    private func message(
        _ symbol: String, _ title: String, _ detail: String, _ label: String, _ action: @escaping () -> Void
    ) -> some View {
        VStack(spacing: 8) {
            Spacer()
            Image(systemName: symbol).font(.system(size: 30)).foregroundStyle(.teal)
            Text(title).font(.headline)
            Text(detail).foregroundStyle(.secondary).font(.callout).multilineTextAlignment(.center)
            Button(label, action: action).buttonStyle(.borderedProminent).tint(.teal).background(
                WindowControl()
            ).padding(.top, 4)
            Spacer()
        }.padding(.horizontal)
    }
}

private struct RenewalRow: View {
    let item: Renewal
    let now: Date
    let hidden: Bool
    let showLogos: Bool
    let lastUpdate: Date?

    var body: some View {
        let logo = showLogos ? item.logoURL : nil
        let days = item.daysLeft(from: now)
        let urgency: Color = days == 0 ? .red : days <= 3 ? .orange : .secondary
        HStack(spacing: 10) {
            SubscriptionLogo(name: item.name, url: logo, lastUpdate: lastUpdate)
                .id(logo)
            VStack(alignment: .leading, spacing: 3) {
                Text(item.name).font(.system(size: 14, weight: .medium))
                Text("\(item.monthDay) · \(item.automatic ? "自动" : "手动")")
                    .font(.system(size: 11)).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            Text(hidden ? "••••" : item.amount)
                .font(.system(size: 14, weight: .medium, design: .rounded)).monospacedDigit()
                .minimumScaleFactor(0.75).layoutPriority(1)
            Text(item.label(from: now)).font(.system(size: 12, weight: .medium))
                .foregroundStyle(urgency).frame(width: 54, height: 23)
                .background(urgency.opacity(days <= 3 ? 0.12 : 0), in: Capsule())
        }
        .lineLimit(1).frame(height: 49)
    }
}

private struct Glass: NSViewRepresentable {
    func makeNSView(context: Context) -> NSVisualEffectView {
        let effect = NSVisualEffectView()
        effect.material = .hudWindow
        effect.blendingMode = .behindWindow
        effect.state = .active
        return effect
    }
    func updateNSView(_ view: NSVisualEffectView, context: Context) {}
}
