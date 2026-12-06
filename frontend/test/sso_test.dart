import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';
import 'package:vietbank_procurement_360/core/api_client.dart';
import 'package:vietbank_procurement_360/core/app_state.dart';
import 'package:vietbank_procurement_360/screens/sso_callback_screen.dart';

/// Đăng nhập Microsoft: đổi vé một lần lấy phiên (backend giả lập bằng MockClient, không phải Entra thật).
MockClient ssoBackend(List<String> calls) => MockClient((req) async {
      calls.add('${req.method} ${req.url.path}');
      final path = req.url.path.replaceFirst('/api/v1', '');
      if (path == '/auth/sso/exchange') {
        final body = jsonDecode(req.body) as Map;
        if (body['ticket'] != 't' * 30) {
          return http.Response(jsonEncode({'error': {'code': 'SSO_TICKET_INVALID', 'message': 'expired'}}), 401);
        }
        return http.Response(
          jsonEncode({
            'accessToken': 'a', 'refreshToken': 'r' * 30, 'expiresIn': 900, 'tokenType': 'Bearer', 'authMethod': 'sso_entra',
            'user': {'id': 'u1', 'username': 'buyer1', 'fullName': 'Hoàng Văn Em', 'email': 'b@x', 'roles': ['PURCHASER'], 'permissions': {'task.read': 'own'}, 'mustChangePassword': false},
          }),
          200,
          headers: {'content-type': 'application/json; charset=utf-8'},
        );
      }
      if (path == '/navigation') return http.Response(jsonEncode({'items': []}), 200, headers: {'content-type': 'application/json'});
      return http.Response(jsonEncode({'error': {'code': 'NOT_FOUND', 'message': 'x'}}), 404);
    });

Widget host(AppState state, String? ticket) => ChangeNotifierProvider.value(
      value: state,
      child: MaterialApp(home: SsoCallbackScreen(key: ValueKey(ticket), ticket: ticket)),
    );

void main() {
  test('loginWithSsoTicket gọi /auth/sso/exchange và lưu phiên', () async {
    final calls = <String>[];
    final state = AppState(ApiClient(client: ssoBackend(calls), baseUrl: 'http://t/api/v1'));
    await state.loginWithSsoTicket('t' * 30);
    expect(calls.first, 'POST /api/v1/auth/sso/exchange');
    expect(state.user?.json['username'], 'buyer1');
    expect(state.api.refreshToken, 'r' * 30);
  });

  testWidgets('vé hết hạn hoặc thiếu vé: báo lỗi và có nút quay lại đăng nhập', (tester) async {
    final calls = <String>[];
    final state = AppState(ApiClient(client: ssoBackend(calls), baseUrl: 'http://t/api/v1'));
    await tester.pumpWidget(host(state, 'x' * 30));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('sso-error')), findsOneWidget);
    expect(find.text('Liên kết đăng nhập đã hết hạn hoặc đã dùng. Vui lòng đăng nhập lại.'), findsOneWidget);
    expect(find.text('Designed by Calvin Tran'), findsOneWidget);
    expect(state.user, isNull);

    await tester.pumpWidget(host(state, null));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('sso-error')), findsOneWidget);
  });
}
