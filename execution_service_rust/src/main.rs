
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::time::{SystemTime, UNIX_EPOCH};

fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis()
}

fn read_request(stream: &mut TcpStream) -> (String, String, Vec<u8>) {
    let mut buf = [0u8; 8192];
    let n = stream.read(&mut buf).unwrap_or(0);
    let raw = String::from_utf8_lossy(&buf[..n]).to_string();
    let mut lines = raw.lines();
    let first = lines.next().unwrap_or("").to_string();
    let path = first.split_whitespace().nth(1).unwrap_or("/").to_string();
    let mut content_length: usize = 0;
    for line in raw.lines() {
        let lower = line.to_lowercase();
        if lower.starts_with("content-length:") {
            content_length = line.split(':').nth(1).unwrap_or("0").trim().parse().unwrap_or(0);
        }
        if line.trim().is_empty() { break; }
    }
    let header_end = raw.find("\r\n\r\n").map(|x| x+4).unwrap_or(n);
    let mut body = buf[header_end.min(n)..n].to_vec();
    while body.len() < content_length {
        let mut more = vec![0u8; content_length - body.len()];
        let m = stream.read(&mut more).unwrap_or(0);
        if m == 0 { break; }
        body.extend_from_slice(&more[..m]);
    }
    (first, path, body)
}

fn respond(stream: &mut TcpStream, status: &str, body: &str) {
    let allowed_origin = std::env::var("CORS_ALLOWED_ORIGIN").unwrap_or_else(|_| "http://localhost:3000".to_string());
    let resp = format!(
        "HTTP/1.1 {}\r\nContent-Type: application/json\r\nAccess-Control-Allow-Origin: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        status,
        allowed_origin,
        body.as_bytes().len(),
        body
    );
    let _ = stream.write_all(resp.as_bytes());
}

fn handle(mut stream: TcpStream) {
    let (_first, path, body) = read_request(&mut stream);
    if path == "/health" {
        let body = format!(r#"{{"ok":true,"service":"rust_simulated_execution","version":"0.1.0","ts_ms":{}}}"#, now_ms());
        respond(&mut stream, "200 OK", &body);
        return;
    }
    if path == "/execute" {
        let body_len = body.len();
        let body_text = String::from_utf8_lossy(&body);
        let action = if body_text.contains("PRE_OPEN") { "PRE_OPEN" }
            else if body_text.contains("\"OPEN\"") { "OPEN" }
            else if body_text.contains("PRE_CLOSE") { "PRE_CLOSE" }
            else if body_text.contains("\"CLOSE\"") { "CLOSE" }
            else { "UNKNOWN" };
        let response = format!(
            r#"{{"ok":true,"service":"rust_simulated_execution","mode":"paper_sim","action":"{}","accepted":true,"body_bytes":{},"ts_ms":{},"note":"simulated only; no live order sent"}}"#,
            action,
            body_len,
            now_ms()
        );
        respond(&mut stream, "200 OK", &response);
        return;
    }
    respond(&mut stream, "404 Not Found", r#"{"ok":false,"error":"not_found"}"#);
}

fn main() {
    let addr = std::env::var("RUST_EXECUTOR_BIND").unwrap_or_else(|_| "0.0.0.0:9001".to_string());
    let listener = TcpListener::bind(&addr).expect("bind rust executor");
    println!("Rust simulated execution service listening on {}", addr);
    for stream in listener.incoming() {
        match stream {
            Ok(s) => handle(s),
            Err(e) => eprintln!("connection error: {}", e),
        }
    }
}
